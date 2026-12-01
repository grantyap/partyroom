import { ConvexError } from "convex/values";
import { components } from "./_generated/api";
import { env, type MutationCtx, type QueryCtx } from "./_generated/server";
import { isAnonymousUser } from "./capabilities";

export const PREMIUM_REQUIRED_ERROR_CODE = "PREMIUM_REQUIRED" as const;

type BillingUser = {
  _id: string;
  email?: string;
  emailVerified?: boolean;
  isAnonymous?: boolean | null;
};

export async function getBillingCustomer(ctx: QueryCtx, user: BillingUser) {
  if (isAnonymousUser(user)) return null;
  const [primary, deletions] = await Promise.all([
    ctx.runQuery(components.stripe.public.getCustomerByUserId, {
      userId: user._id,
    }),
    ctx.db
      .query("billingCustomerDeletions")
      .withIndex("by_user", (q) => q.eq("userId", user._id))
      .unique(),
  ]);
  const deletedIds = new Set(deletions?.deletedCustomerIds ?? []);
  const isOwnedLiveCustomer = (
    candidate: NonNullable<typeof primary> | null,
  ): candidate is NonNullable<typeof primary> =>
    Boolean(
      candidate &&
      !deletedIds.has(candidate.stripeCustomerId) &&
      candidate.metadata?.userId === user._id,
    );
  if (isOwnedLiveCustomer(primary)) return primary;
  // @convex-dev/stripe's handleCustomerDeleted scrubs metadata/email while keeping userId indexed,
  // so a deleted customer can shadow a replacement row in getCustomerByUserId (.first()).
  const subscriptions = await ctx.runQuery(components.stripe.public.listSubscriptionsByUserId, {
    userId: user._id,
  });
  const seen = new Set<string>();
  for (let i = subscriptions.length - 1; i >= 0; i -= 1) {
    const stripeCustomerId = subscriptions[i]!.stripeCustomerId;
    if (seen.has(stripeCustomerId) || deletedIds.has(stripeCustomerId)) continue;
    seen.add(stripeCustomerId);
    const candidate = await ctx.runQuery(components.stripe.public.getCustomer, {
      stripeCustomerId,
    });
    if (isOwnedLiveCustomer(candidate)) return candidate;
  }
  if (user.email) {
    const byEmail = await ctx.runQuery(components.stripe.public.getCustomerByEmail, {
      email: user.email.trim().toLowerCase(),
    });
    if (isOwnedLiveCustomer(byEmail)) return byEmail;
  }
  return null;
}

export function subscriptionEntitlement(
  subscription: {
    status: string;
    priceId: string;
    currentPeriodEnd: number;
    cancelAt?: number;
  },
  priceId: string,
) {
  if (subscription.priceId !== priceId) return { premium: false, accessUntil: 0 };
  if (subscription.status === "active") {
    const cancellation = subscription.cancelAt ? subscription.cancelAt * 1000 : Infinity;
    return {
      premium: true,
      accessUntil: Math.min(subscription.currentPeriodEnd * 1000, cancellation),
    };
  }
  // Stripe's Billing retry schedule owns the renewal grace window: subscriptions stay past_due
  // while retrying and transition to unpaid or canceled once retries are exhausted.
  if (subscription.status === "past_due") {
    return { premium: true, accessUntil: 0 };
  }
  // Initial incomplete payments, unpaid, canceled subscriptions and trials do not grant Premium.
  return { premium: false, accessUntil: 0 };
}

export async function resolveSubscriptionState<
  T extends {
    stripeSubscriptionId: string;
    status: string;
    priceId: string;
    currentPeriodEnd: number;
    cancelAtPeriodEnd: boolean;
    cancelAt?: number;
  },
>(ctx: QueryCtx, subscription: T): Promise<T> {
  const guard = await ctx.db
    .query("billingSubscriptionGuards")
    .withIndex("by_subscription", (q) =>
      q.eq("stripeSubscriptionId", subscription.stripeSubscriptionId),
    )
    .unique();
  // An unguarded component row has not yet been confirmed against Stripe; treat it as incomplete
  // so a stale first webhook cannot grant Premium before reconciliation runs.
  if (!guard || (!guard.terminal && guard.status === undefined)) {
    return { ...subscription, status: "incomplete" };
  }
  if (guard.terminal) {
    return {
      ...subscription,
      status: "canceled",
      cancelAtPeriodEnd: guard.cancelAtPeriodEnd ?? subscription.cancelAtPeriodEnd,
      currentPeriodEnd: guard.currentPeriodEnd ?? subscription.currentPeriodEnd,
      cancelAt: guard.cancelAt ?? subscription.cancelAt,
    };
  }
  return {
    ...subscription,
    status: guard.status!,
    priceId: guard.priceId ?? subscription.priceId,
    currentPeriodEnd: guard.currentPeriodEnd ?? subscription.currentPeriodEnd,
    cancelAtPeriodEnd: guard.cancelAtPeriodEnd ?? subscription.cancelAtPeriodEnd,
    cancelAt: guard.cancelAt,
  };
}

export async function getPremiumAccess(ctx: QueryCtx, user: BillingUser) {
  if (isAnonymousUser(user)) return { premium: false, accessUntil: 0, complimentary: false };
  if (user.emailVerified && user.email) {
    const grant = await ctx.db
      .query("complimentaryGrants")
      .withIndex("by_email", (q) => q.eq("email", user.email!.trim().toLowerCase()))
      .unique();
    if (grant?.status === "active") {
      return { premium: true, accessUntil: 0, complimentary: true };
    }
  }
  if (!env.STRIPE_PREMIUM_PRICE_ID) {
    return { premium: false, accessUntil: 0, complimentary: false };
  }
  const customer = await getBillingCustomer(ctx, user);
  if (!customer) return { premium: false, accessUntil: 0, complimentary: false };
  const subscriptions = await ctx.runQuery(components.stripe.public.listSubscriptions, {
    stripeCustomerId: customer.stripeCustomerId,
  });
  let premium = false;
  let accessUntil = 0;
  for (const rawSubscription of subscriptions) {
    const subscription = await resolveSubscriptionState(ctx, rawSubscription);
    const entitlement = subscriptionEntitlement(subscription, env.STRIPE_PREMIUM_PRICE_ID);
    if (!entitlement.premium) continue;
    premium = true;
    accessUntil = Math.max(accessUntil, entitlement.accessUntil);
  }
  return { premium, accessUntil, complimentary: false };
}

export async function requirePremium(ctx: QueryCtx | MutationCtx, user: BillingUser) {
  const access = await getPremiumAccess(ctx, user);
  if (!access.premium) {
    throw new ConvexError({
      code: PREMIUM_REQUIRED_ERROR_CODE,
      message: "Premium subscription required",
    });
  }
}
