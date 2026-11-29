import { StripeSubscriptions } from "@convex-dev/stripe";
import Stripe from "stripe";
import { v } from "convex/values";
import { components, internal } from "./_generated/api";
import {
  action,
  env,
  internalMutation,
  internalQuery,
  query,
  type ActionCtx,
  type QueryCtx,
} from "./_generated/server";
import { getCurrentUserImpl } from "./auth";
import {
  getBillingCustomer,
  getPremiumAccess,
  resolveSubscriptionState,
  subscriptionEntitlement,
} from "./billingAccess";
import { isAnonymousUser } from "./capabilities";

const stripeClient = () => new StripeSubscriptions(components.stripe);

function stripeApi() {
  if (!env.STRIPE_SECRET_KEY) throw new Error("Stripe API key is not configured");
  return new Stripe(env.STRIPE_SECRET_KEY, { httpClient: Stripe.createFetchHttpClient() });
}

async function findNonTerminalPremiumSubscription<
  T extends {
    stripeSubscriptionId: string;
    status: string;
    priceId: string;
    currentPeriodEnd: number;
    cancelAt?: number;
    cancelAtPeriodEnd: boolean;
  },
>(ctx: QueryCtx, subscriptions: T[], priceId: string | undefined): Promise<T | undefined> {
  if (!priceId) return undefined;
  const nonTerminal: T[] = [];
  for (const raw of subscriptions) {
    const s = await resolveSubscriptionState(ctx, raw);
    if (s.priceId !== priceId || s.status === "canceled" || s.status === "incomplete_expired") {
      continue;
    }
    nonTerminal.push(s);
  }
  return nonTerminal.find((s) => subscriptionEntitlement(s, priceId).premium) ?? nonTerminal[0];
}

/** Webhook-synchronized access; accessUntil is Unix milliseconds. Checkout redirects grant nothing. */
export const status = query({
  args: {},
  returns: v.object({
    premium: v.boolean(),
    accessUntil: v.number(),
    complimentary: v.boolean(),
    hasBillingAccount: v.boolean(),
    subscription: v.union(
      v.null(),
      v.object({
        status: v.string(),
        cancelAtPeriodEnd: v.boolean(),
      }),
    ),
  }),
  handler: async (ctx) => {
    const user = await getCurrentUserImpl(ctx);
    const customer = user ? await getBillingCustomer(ctx, user) : null;
    const subscriptions = customer
      ? await ctx.runQuery(components.stripe.public.listSubscriptions, {
          stripeCustomerId: customer.stripeCustomerId,
        })
      : [];
    // Terminal subscriptions keep portal history available but allow a new purchase.
    const subscription = await findNonTerminalPremiumSubscription(
      ctx,
      subscriptions,
      env.STRIPE_PREMIUM_PRICE_ID,
    );
    const access = user
      ? await getPremiumAccess(ctx, user)
      : { premium: false, accessUntil: 0, complimentary: false };
    return {
      ...access,
      hasBillingAccount: Boolean(customer),
      subscription: subscription
        ? {
            status: subscription.status,
            cancelAtPeriodEnd: subscription.cancelAtPeriodEnd,
          }
        : null,
    };
  },
});

export const checkout = action({
  args: {},
  returns: v.object({ sessionId: v.string(), url: v.union(v.string(), v.null()) }),
  handler: async (ctx): Promise<{ sessionId: string; url: string | null }> => {
    const account = await ctx.runQuery(internal.billing.account, {});
    if (!account.emailVerified) throw new Error("Verify your email before starting Checkout");
    if (account.premium) throw new Error("Premium is already active");
    if (account.hasNonTerminalSubscription) {
      throw new Error("Manage your existing Premium subscription in the billing portal");
    }
    if (!env.STRIPE_PREMIUM_PRICE_ID) throw new Error("Stripe price is not configured");
    if (!env.SITE_URL) throw new Error("SITE_URL is not configured");

    const stripe = stripeApi();
    const client = stripeClient();
    const customerId =
      account.customerId ??
      (
        await client.createCustomer(ctx, {
          email: account.email,
          name: account.name,
          metadata: { userId: account.userId },
          idempotencyKey: account.customerIdempotencyKey,
        })
      ).customerId;

    // Observe sessions before subscriptions: completion during this request must not open a second purchase.
    const sessions = await stripe.checkout.sessions.list({ customer: customerId, limit: 100 });
    const previous = sessions.data.find((session) => session.metadata?.partyroomPremium === "v1");
    if (previous?.status === "open" && !previous.managed_payments?.enabled) {
      await stripe.checkout.sessions.expire(previous.id, undefined, {
        idempotencyKey: `partyroom-expire-checkout-${previous.id}`,
      });
    }
    for await (const subscription of stripe.subscriptions.list({
      customer: customerId,
      status: "all",
      limit: 100,
    })) {
      if (
        subscription.items.data.some((item) => item.price.id === env.STRIPE_PREMIUM_PRICE_ID) &&
        subscription.status !== "canceled" &&
        subscription.status !== "incomplete_expired"
      ) {
        throw new Error("Manage your existing Premium subscription in the billing portal");
      }
    }
    if (previous?.status === "open" && previous.managed_payments?.enabled) {
      return { sessionId: previous.id, url: previous.url };
    }

    // Fixed server-side price and redirect origins. No client-supplied billing identity.
    // Key concurrent session creation so two tabs receive the same payable Checkout session.
    const session = await stripe.checkout.sessions.create(
      {
        customer: customerId,
        line_items: [{ price: env.STRIPE_PREMIUM_PRICE_ID, quantity: 1 }],
        mode: "subscription",
        managed_payments: { enabled: true },
        success_url: new URL("/app/settings?billing=success", env.SITE_URL).href,
        cancel_url: new URL("/app/settings?billing=canceled", env.SITE_URL).href,
        subscription_data: { metadata: { userId: account.userId } },
        metadata: { partyroomPremium: "v1", userId: account.userId },
      },
      { idempotencyKey: `partyroom-checkout-${customerId}-${previous?.id ?? "first"}` },
    );
    if (!session.managed_payments?.enabled) {
      if (session.status !== "expired" && session.status !== "complete") {
        await stripe.checkout.sessions
          .expire(session.id, undefined, {
            idempotencyKey: `partyroom-expire-checkout-${session.id}`,
          })
          .catch(() => {});
      }
      throw new Error("Stripe did not enable Managed Payments for this Checkout session");
    }
    return { sessionId: session.id, url: session.url };
  },
});

// Configure the Stripe portal for period-end cancellation, payment-method updates and
// invoices; disable plan changes. Retry settings must preserve the seven-day renewal grace.
export const portal = action({
  args: {},
  returns: v.object({ url: v.string() }),
  handler: async (ctx): Promise<{ url: string }> => {
    const account = await ctx.runQuery(internal.billing.account, {});
    if (!account.customerId) throw new Error("No billing account found");
    if (!env.SITE_URL) throw new Error("SITE_URL is not configured");
    return await stripeClient().createCustomerPortalSession(ctx, {
      customerId: account.customerId,
      returnUrl: new URL("/app/settings", env.SITE_URL).href,
    });
  },
});

export const account = internalQuery({
  args: {},
  returns: v.object({
    userId: v.string(),
    email: v.string(),
    emailVerified: v.boolean(),
    name: v.optional(v.string()),
    customerId: v.union(v.string(), v.null()),
    customerIdempotencyKey: v.string(),
    premium: v.boolean(),
    hasNonTerminalSubscription: v.boolean(),
  }),
  handler: async (ctx) => {
    const user = await getCurrentUserImpl(ctx);
    if (!user || isAnonymousUser(user)) throw new Error("Registered account required");
    if (!user.email) throw new Error("Email required");
    const customer = await getBillingCustomer(ctx, user);
    const subscriptions = customer
      ? await ctx.runQuery(components.stripe.public.listSubscriptions, {
          stripeCustomerId: customer.stripeCustomerId,
        })
      : [];
    let customerIdempotencyKey = user._id;
    if (!customer) {
      const deletions = await ctx.db
        .query("billingCustomerDeletions")
        .withIndex("by_user", (q) => q.eq("userId", user._id))
        .unique();
      const deletedCount = deletions?.deletedCustomerIds.length ?? 0;
      if (deletedCount > 0) {
        customerIdempotencyKey = `${user._id}-v${deletedCount}`;
      } else {
        const scrubbed = await ctx.runQuery(components.stripe.public.getCustomerByUserId, {
          userId: user._id,
        });
        if (scrubbed) {
          customerIdempotencyKey = `${user._id}-v1`;
        }
      }
    }
    const access = await getPremiumAccess(ctx, user);
    return {
      userId: user._id,
      email: user.email.trim().toLowerCase(),
      emailVerified: "emailVerified" in user && user.emailVerified === true,
      name: user.name,
      customerId: customer?.stripeCustomerId ?? null,
      customerIdempotencyKey,
      premium: access.premium,
      hasNonTerminalSubscription: Boolean(
        await findNonTerminalPremiumSubscription(ctx, subscriptions, env.STRIPE_PREMIUM_PRICE_ID),
      ),
    };
  },
});

export const recordCustomerDeleted = internalMutation({
  args: {
    stripeCustomerId: v.string(),
    userId: v.optional(v.string()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const userId =
      args.userId ??
      (
        await ctx.runQuery(components.stripe.public.getCustomer, {
          stripeCustomerId: args.stripeCustomerId,
        })
      )?.userId;
    if (!userId) return null;
    const existing = await ctx.db
      .query("billingCustomerDeletions")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .unique();
    if (!existing) {
      await ctx.db.insert("billingCustomerDeletions", {
        userId,
        deletedCustomerIds: [args.stripeCustomerId],
      });
    } else if (!existing.deletedCustomerIds.includes(args.stripeCustomerId)) {
      await ctx.db.patch(existing._id, {
        deletedCustomerIds: [...existing.deletedCustomerIds, args.stripeCustomerId],
      });
    }
    // Re-scrub in the same mutation so a concurrent customer.updated cannot leave a restored email.
    await ctx.runMutation(components.stripe.private.handleCustomerDeleted, {
      stripeCustomerId: args.stripeCustomerId,
    });
    return null;
  },
});

export const rescrubDeletedCustomer = internalMutation({
  args: {
    stripeCustomerId: v.string(),
    userId: v.optional(v.string()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const userId =
      args.userId ??
      (
        await ctx.runQuery(components.stripe.public.getCustomer, {
          stripeCustomerId: args.stripeCustomerId,
        })
      )?.userId;
    if (!userId) return null;
    const deletions = await ctx.db
      .query("billingCustomerDeletions")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .unique();
    if (deletions?.deletedCustomerIds.includes(args.stripeCustomerId)) {
      await ctx.runMutation(components.stripe.private.handleCustomerDeleted, {
        stripeCustomerId: args.stripeCustomerId,
      });
    }
    return null;
  },
});

export const recordSubscriptionWebhook = internalMutation({
  args: {
    stripeSubscriptionId: v.string(),
    terminal: v.boolean(),
    stripeCustomerId: v.string(),
    currentPeriodEnd: v.number(),
    cancelAtPeriodEnd: v.boolean(),
    cancelAt: v.optional(v.number()),
    quantity: v.number(),
    priceId: v.optional(v.string()),
    metadata: v.any(),
  },
  returns: v.object({
    action: v.union(v.literal("ok"), v.literal("refresh_from_stripe")),
    revision: v.number(),
  }),
  handler: async (ctx, args) => {
    const existing = await ctx.db
      .query("billingSubscriptionGuards")
      .withIndex("by_subscription", (q) => q.eq("stripeSubscriptionId", args.stripeSubscriptionId))
      .unique();
    const revision = (existing?.revision ?? 0) + 1;

    // Terminal states (deleted / canceled / incomplete_expired) are permanent in Stripe.
    if (existing?.terminal || args.terminal) {
      const terminalFields = {
        revision,
        terminal: true,
        stripeCustomerId: existing?.stripeCustomerId ?? args.stripeCustomerId,
        status: "canceled",
        priceId: existing?.priceId ?? args.priceId,
        currentPeriodEnd: args.terminal
          ? args.currentPeriodEnd
          : (existing?.currentPeriodEnd ?? args.currentPeriodEnd),
        cancelAtPeriodEnd: args.terminal
          ? args.cancelAtPeriodEnd
          : (existing?.cancelAtPeriodEnd ?? args.cancelAtPeriodEnd),
        cancelAt: args.terminal ? args.cancelAt : existing?.cancelAt,
        quantity: existing?.quantity ?? args.quantity,
        metadata: existing?.metadata ?? args.metadata,
      };
      if (!existing) {
        await ctx.db.insert("billingSubscriptionGuards", {
          stripeSubscriptionId: args.stripeSubscriptionId,
          ...terminalFields,
        });
      } else {
        await ctx.db.patch(existing._id, terminalFields);
      }
      await ctx.runMutation(components.stripe.private.handleSubscriptionDeleted, {
        stripeSubscriptionId: args.stripeSubscriptionId,
        cancelAtPeriodEnd: terminalFields.cancelAtPeriodEnd,
        currentPeriodEnd: terminalFields.currentPeriodEnd,
        cancelAt: terminalFields.cancelAt,
      });
      return { action: "ok" as const, revision };
    }

    // Non-terminal webhooks always reconcile authoritative state from Stripe, gated by revision.
    // Preserve the previously confirmed snapshot (or hold "incomplete" until first confirmation)
    // and restore the component row immediately so out-of-order/failed deliveries never leak access.
    const preserved =
      existing?.status !== undefined
        ? {
            stripeCustomerId: existing.stripeCustomerId ?? args.stripeCustomerId,
            status: existing.status,
            priceId: existing.priceId ?? args.priceId,
            currentPeriodEnd: existing.currentPeriodEnd ?? args.currentPeriodEnd,
            cancelAtPeriodEnd: existing.cancelAtPeriodEnd ?? args.cancelAtPeriodEnd,
            cancelAt: existing.cancelAt,
            quantity: existing.quantity ?? args.quantity,
            metadata: existing.metadata ?? args.metadata,
          }
        : {
            stripeCustomerId: args.stripeCustomerId,
            status: "incomplete",
            priceId: args.priceId,
            currentPeriodEnd: args.currentPeriodEnd,
            cancelAtPeriodEnd: args.cancelAtPeriodEnd,
            cancelAt: args.cancelAt,
            quantity: args.quantity,
            metadata: args.metadata,
          };
    if (!existing) {
      await ctx.db.insert("billingSubscriptionGuards", {
        stripeSubscriptionId: args.stripeSubscriptionId,
        revision,
        terminal: false,
        ...preserved,
      });
    } else {
      await ctx.db.patch(existing._id, { revision });
    }
    await ctx.runMutation(components.stripe.private.handleSubscriptionUpdated, {
      stripeSubscriptionId: args.stripeSubscriptionId,
      stripeCustomerId: preserved.stripeCustomerId,
      status: preserved.status,
      currentPeriodEnd: preserved.currentPeriodEnd,
      cancelAtPeriodEnd: preserved.cancelAtPeriodEnd,
      cancelAt: preserved.cancelAt,
      quantity: preserved.quantity,
      priceId: preserved.priceId,
      metadata: preserved.metadata,
    });
    return { action: "refresh_from_stripe" as const, revision };
  },
});

function deriveCancelAtPeriodEnd(
  cancelAtPeriodEnd: boolean,
  cancelAt: number | undefined,
  currentPeriodEnd: number,
): boolean {
  if (cancelAtPeriodEnd) return true;
  if (typeof cancelAt !== "number" || cancelAt <= 0 || currentPeriodEnd <= 0) return false;
  return Math.abs(cancelAt - currentPeriodEnd) <= 300;
}

export const commitSubscriptionRefresh = internalMutation({
  args: {
    stripeSubscriptionId: v.string(),
    expectedRevision: v.number(),
    stripeCustomerId: v.string(),
    status: v.string(),
    currentPeriodEnd: v.number(),
    cancelAtPeriodEnd: v.boolean(),
    cancelAt: v.optional(v.number()),
    quantity: v.number(),
    priceId: v.optional(v.string()),
    metadata: v.any(),
  },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const guard = await ctx.db
      .query("billingSubscriptionGuards")
      .withIndex("by_subscription", (q) => q.eq("stripeSubscriptionId", args.stripeSubscriptionId))
      .unique();
    if (!guard || guard.revision !== args.expectedRevision || guard.terminal) {
      return false;
    }
    const terminal = args.status === "canceled" || args.status === "incomplete_expired";
    const cancelAtPeriodEnd = deriveCancelAtPeriodEnd(
      args.cancelAtPeriodEnd,
      args.cancelAt,
      args.currentPeriodEnd,
    );
    await ctx.db.patch(guard._id, {
      revision: guard.revision + 1,
      terminal,
      stripeCustomerId: args.stripeCustomerId,
      status: terminal ? "canceled" : args.status,
      priceId: args.priceId,
      currentPeriodEnd: args.currentPeriodEnd,
      cancelAtPeriodEnd,
      cancelAt: args.cancelAt,
      quantity: args.quantity,
      metadata: args.metadata,
    });
    if (terminal) {
      await ctx.runMutation(components.stripe.private.handleSubscriptionDeleted, {
        stripeSubscriptionId: args.stripeSubscriptionId,
        cancelAtPeriodEnd,
        currentPeriodEnd: args.currentPeriodEnd,
        cancelAt: args.cancelAt,
      });
    } else {
      await ctx.runMutation(components.stripe.private.handleSubscriptionUpdated, {
        stripeSubscriptionId: args.stripeSubscriptionId,
        stripeCustomerId: args.stripeCustomerId,
        status: args.status,
        currentPeriodEnd: args.currentPeriodEnd,
        cancelAtPeriodEnd,
        cancelAt: args.cancelAt,
        quantity: args.quantity,
        priceId: args.priceId,
        metadata: args.metadata,
      });
    }
    return true;
  },
});

/** Reconcile out-of-order Stripe subscription webhooks after @convex-dev/stripe's default sync. */
export async function reconcileSubscriptionWebhook(
  ctx: Pick<ActionCtx, "runMutation">,
  event:
    | Stripe.CustomerSubscriptionCreatedEvent
    | Stripe.CustomerSubscriptionUpdatedEvent
    | Stripe.CustomerSubscriptionDeletedEvent,
) {
  const subscription = event.data.object;
  const isTerminal =
    event.type === "customer.subscription.deleted" ||
    subscription.status === "canceled" ||
    subscription.status === "incomplete_expired";
  const eventItem =
    (env.STRIPE_PREMIUM_PRICE_ID
      ? subscription.items?.data?.find((entry) => entry.price?.id === env.STRIPE_PREMIUM_PRICE_ID)
      : undefined) ?? subscription.items?.data?.[0];
  const decision = await ctx.runMutation(internal.billing.recordSubscriptionWebhook, {
    stripeSubscriptionId: subscription.id,
    terminal: isTerminal,
    stripeCustomerId:
      typeof subscription.customer === "string" ? subscription.customer : subscription.customer.id,
    currentPeriodEnd: eventItem?.current_period_end ?? 0,
    cancelAtPeriodEnd: subscription.cancel_at_period_end ?? false,
    cancelAt: subscription.cancel_at ?? undefined,
    quantity: eventItem?.quantity ?? 1,
    priceId: eventItem?.price?.id || undefined,
    metadata: subscription.metadata || {},
  });
  if (decision.action === "refresh_from_stripe") {
    const current = await stripeApi().subscriptions.retrieve(subscription.id);
    const item =
      (env.STRIPE_PREMIUM_PRICE_ID
        ? current.items.data.find((entry) => entry.price.id === env.STRIPE_PREMIUM_PRICE_ID)
        : undefined) ?? current.items.data[0];
    await ctx.runMutation(internal.billing.commitSubscriptionRefresh, {
      stripeSubscriptionId: current.id,
      expectedRevision: decision.revision,
      stripeCustomerId:
        typeof current.customer === "string" ? current.customer : current.customer.id,
      status: current.status,
      currentPeriodEnd: item?.current_period_end ?? 0,
      cancelAtPeriodEnd: current.cancel_at_period_end ?? false,
      cancelAt: current.cancel_at ?? undefined,
      quantity: item?.quantity ?? 1,
      priceId: item?.price?.id || undefined,
      metadata: current.metadata || {},
    });
  }
}

/** Import complimentary early-access grants into Convex (e.g. via scripts/import-early-access.py).
 * Reruns are idempotent and never restore a revoked grant.
 */
export const importEarlyAccess = internalMutation({
  args: {
    recipients: v.array(v.object({ email: v.string(), name: v.optional(v.string()) })),
    expectedLivemode: v.optional(v.boolean()),
  },
  returns: v.object({
    granted: v.number(),
    skippedExisting: v.number(),
    skippedRevoked: v.number(),
  }),
  handler: async (ctx, args) => {
    if (args.expectedLivemode !== undefined) {
      const key = env.STRIPE_SECRET_KEY;
      if (!key) throw new Error("Stripe API key is not configured");
      const livemode = key.startsWith("sk_live_") || key.startsWith("rk_live_");
      if (livemode !== args.expectedLivemode) {
        throw new Error(
          args.expectedLivemode
            ? "Expected a live Stripe API key for live early-access import"
            : "Expected a test Stripe API key for sandbox early-access import",
        );
      }
    }
    let granted = 0;
    let skippedExisting = 0;
    let skippedRevoked = 0;
    for (const recipient of args.recipients) {
      const email = recipient.email.trim().toLowerCase();
      if (!email) throw new Error("Recipient email is required");
      const existing = await ctx.db
        .query("complimentaryGrants")
        .withIndex("by_email", (q) => q.eq("email", email))
        .unique();
      if (existing) {
        if (existing.status === "revoked") skippedRevoked += 1;
        else skippedExisting += 1;
        continue;
      }
      await ctx.db.insert("complimentaryGrants", {
        email,
        name: recipient.name?.trim() || undefined,
        status: "active",
      });
      granted += 1;
    }
    return { granted, skippedExisting, skippedRevoked };
  },
});

export const revokeEarlyAccess = internalMutation({
  args: { email: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const email = args.email.trim().toLowerCase();
    const existing = await ctx.db
      .query("complimentaryGrants")
      .withIndex("by_email", (q) => q.eq("email", email))
      .unique();
    if (existing) {
      await ctx.db.patch(existing._id, { status: "revoked", revokedAt: Date.now() });
    } else {
      await ctx.db.insert("complimentaryGrants", {
        email,
        status: "revoked",
        revokedAt: Date.now(),
      });
    }
    return null;
  },
});
