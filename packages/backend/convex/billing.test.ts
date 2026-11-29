import betterAuthTest from "@convex-dev/better-auth/test";
import { StripeSubscriptions } from "@convex-dev/stripe";
import { convexTest } from "convex-test";
import { ConvexError } from "convex/values";
import Stripe from "stripe";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { api, components, internal } from "./_generated/api";
import { authComponent } from "./auth";
import {
  getBillingCustomer,
  getPremiumAccess,
  PREMIUM_REQUIRED_ERROR_CODE,
  subscriptionEntitlement,
} from "./billingAccess";
import { presence } from "./presenceComponent";
import { requireRoomAction } from "./rooms";
import { defaultRoomMemberPermissions } from "./rooms.schema";
import schema from "./schema";
import { modules, registerStripe } from "./test.setup";

const now = 1_800_000_000_000;
const host = { _id: "host", email: "host@example.com", emailVerified: true, name: "Host" };

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(now);
  vi.stubEnv("STRIPE_PREMIUM_PRICE_ID", "price_premium");
  vi.stubEnv("SITE_URL", "https://partyroom.example");
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

function billingTest() {
  const t = convexTest(schema, modules);
  betterAuthTest.register(t);
  registerStripe(t);
  return t;
}

async function seed(
  t: ReturnType<typeof billingTest>,
  status = "active",
  userId = host._id,
  email = host.email,
  options?: {
    stripeCustomerId?: string;
    stripeSubscriptionId?: string;
    currentPeriodEnd?: number;
    cancelAtPeriodEnd?: boolean;
    cancelAt?: number;
  },
) {
  const stripeCustomerId = options?.stripeCustomerId ?? "cus_host";
  const stripeSubscriptionId = options?.stripeSubscriptionId ?? "sub_host";
  const currentPeriodEnd = options?.currentPeriodEnd ?? (now + 30 * 86_400_000) / 1000;
  const cancelAtPeriodEnd = options?.cancelAtPeriodEnd ?? false;
  const cancelAt = options?.cancelAt;
  const terminal = status === "canceled" || status === "incomplete_expired";
  await t.mutation(components.stripe.public.createOrUpdateCustomer, {
    stripeCustomerId,
    email,
    metadata: { userId },
  });
  await t.mutation(components.stripe.private.handleSubscriptionUpdated, {
    stripeSubscriptionId,
    stripeCustomerId,
    status,
    currentPeriodEnd,
    cancelAtPeriodEnd,
    cancelAt,
    priceId: "price_premium",
    metadata: { userId },
  });
  await t.run(async (ctx) => {
    const existing = await ctx.db
      .query("billingSubscriptionGuards")
      .withIndex("by_subscription", (q) => q.eq("stripeSubscriptionId", stripeSubscriptionId))
      .unique();
    const fields = {
      revision: (existing?.revision ?? 0) + 1,
      terminal,
      stripeCustomerId,
      status: terminal ? "canceled" : status,
      priceId: "price_premium",
      currentPeriodEnd,
      cancelAtPeriodEnd,
      cancelAt,
      quantity: 1,
      metadata: { userId },
    };
    if (existing) {
      await ctx.db.patch(existing._id, fields);
    } else {
      await ctx.db.insert("billingSubscriptionGuards", {
        stripeSubscriptionId,
        ...fields,
      });
    }
  });
}

function stripeResponses(
  respond: (url: URL, method: string, body: string, headers: Headers) => unknown,
) {
  vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_not_a_real_key");
  // Vitest resolves Stripe's Node entrypoint; mirror Convex's V8 runtime by using fetch.
  vi.spyOn(
    StripeSubscriptions.prototype as unknown as { stripe(): Stripe },
    "stripe",
  ).mockImplementation(function (this: StripeSubscriptions) {
    return new Stripe(this.apiKey, { httpClient: Stripe.createFetchHttpClient() });
  });
  const fetchMock = vi.fn(async (input: string | URL | Request, options?: RequestInit) => {
    const request = input instanceof Request ? input : null;
    const url = new URL(
      typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
    );
    const method = options?.method ?? request?.method ?? "GET";
    const body =
      typeof options?.body === "string"
        ? options.body
        : request
          ? await request.clone().text()
          : "";
    const headers = new Headers(options?.headers ?? request?.headers);
    const result = respond(url, method, body, headers);
    if (result instanceof Response) return result;
    return new Response(JSON.stringify(result), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

async function postSignedWebhook(
  t: ReturnType<typeof billingTest>,
  event: Record<string, unknown>,
  secret = "whsec_test",
) {
  const payload = JSON.stringify({
    created: Math.floor(now / 1000),
    ...event,
  });
  const signature = await Stripe.webhooks.generateTestHeaderStringAsync({
    payload,
    secret,
    timestamp: Math.floor(now / 1000),
  });
  return await t.fetch("/stripe/webhook", {
    method: "POST",
    body: payload,
    headers: { "stripe-signature": signature },
  });
}

test("only active and past_due subscriptions on the configured Premium price grant access", () => {
  const subscription = {
    status: "active",
    priceId: "price_premium",
    currentPeriodEnd: (now + 1000) / 1000,
  };
  expect(subscriptionEntitlement(subscription, "price_premium")).toEqual({
    premium: true,
    accessUntil: now + 1000,
  });
  expect(subscriptionEntitlement({ ...subscription, status: "past_due" }, "price_premium")).toEqual(
    { premium: true, accessUntil: 0 },
  );
  expect(subscriptionEntitlement(subscription, "another_price")).toEqual({
    premium: false,
    accessUntil: 0,
  });
  for (const status of [
    "canceled",
    "unpaid",
    "incomplete",
    "incomplete_expired",
    "paused",
    "trialing",
  ]) {
    expect(subscriptionEntitlement({ ...subscription, status }, "price_premium")).toEqual({
      premium: false,
      accessUntil: 0,
    });
  }
  expect(
    subscriptionEntitlement({ ...subscription, cancelAt: now / 1000 }, "price_premium"),
  ).toEqual({ premium: true, accessUntil: now });
});

test("complimentary grants require verified email and Stripe customers are never claimed by email", async () => {
  const t = billingTest();
  vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_not_a_real_key");
  expect(
    await t.mutation(internal.billing.importEarlyAccess, {
      recipients: [{ email: "  HOST@Example.com ", name: "Host" }],
      expectedLivemode: false,
    }),
  ).toEqual({ granted: 1, skippedExisting: 0, skippedRevoked: 0 });

  const user = vi.spyOn(authComponent, "getAuthUser");
  user.mockResolvedValue({ ...host, emailVerified: false } as never);
  expect(await t.query(api.billing.status, {})).toMatchObject({
    premium: false,
    complimentary: false,
    hasBillingAccount: false,
  });

  user.mockResolvedValue(host as never);
  expect(await t.query(api.billing.status, {})).toMatchObject({
    premium: true,
    complimentary: true,
    hasBillingAccount: false,
  });
  expect(await t.run((ctx) => getPremiumAccess(ctx, { ...host, isAnonymous: true }))).toMatchObject(
    { premium: false, complimentary: false },
  );

  // An unlinked Stripe customer with a matching email is never attached to a user by email.
  await t.mutation(components.stripe.public.createOrUpdateCustomer, {
    stripeCustomerId: "cus_unlinked",
    email: host.email,
    metadata: {},
  });
  expect(await t.run((ctx) => getBillingCustomer(ctx, host))).toBeNull();
});

test("early-access import checks Stripe mode, is idempotent, and preserves revocations", async () => {
  const t = billingTest();
  await expect(
    t.mutation(internal.billing.importEarlyAccess, {
      recipients: [{ email: host.email }],
      expectedLivemode: false,
    }),
  ).rejects.toThrow("Stripe API key is not configured");

  vi.stubEnv("STRIPE_SECRET_KEY", "sk_live_not_a_real_key");
  await expect(
    t.mutation(internal.billing.importEarlyAccess, {
      recipients: [{ email: host.email }],
      expectedLivemode: false,
    }),
  ).rejects.toThrow("Expected a test Stripe API key");

  vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_not_a_real_key");
  await expect(
    t.mutation(internal.billing.importEarlyAccess, {
      recipients: [{ email: host.email }],
      expectedLivemode: true,
    }),
  ).rejects.toThrow("Expected a live Stripe API key");

  expect(
    await t.mutation(internal.billing.importEarlyAccess, {
      recipients: [{ email: host.email, name: "Host" }],
      expectedLivemode: false,
    }),
  ).toEqual({ granted: 1, skippedExisting: 0, skippedRevoked: 0 });

  expect(
    await t.mutation(internal.billing.importEarlyAccess, {
      recipients: [{ email: host.email }],
      expectedLivemode: false,
    }),
  ).toEqual({ granted: 0, skippedExisting: 1, skippedRevoked: 0 });

  await t.mutation(internal.billing.revokeEarlyAccess, { email: host.email });
  expect(await t.run((ctx) => getPremiumAccess(ctx, host))).toMatchObject({
    premium: false,
    complimentary: false,
  });

  // Rerunning the import never restores a revoked grant.
  expect(
    await t.mutation(internal.billing.importEarlyAccess, {
      recipients: [{ email: host.email }],
      expectedLivemode: false,
    }),
  ).toEqual({ granted: 0, skippedExisting: 0, skippedRevoked: 1 });
  expect(await t.run((ctx) => getPremiumAccess(ctx, host))).toMatchObject({
    premium: false,
    complimentary: false,
  });
});

test("guests use their host's subscription; immediate cancellation revokes room operations", async () => {
  const t = billingTest();
  await seed(t);
  vi.spyOn(authComponent, "getAuthUser").mockResolvedValue({
    _id: "guest",
    isAnonymous: true,
  } as never);
  vi.spyOn(authComponent, "getAnyUserById").mockResolvedValue(host as never);
  const roomId = await t.run((ctx) =>
    ctx.db.insert("rooms", {
      owner: host._id,
      name: "paid-room",
      memberPermissions: defaultRoomMemberPermissions,
    }),
  );
  expect((await t.run((ctx) => requireRoomAction(ctx, roomId, "room:read"))).user._id).toBe(
    "guest",
  );
  expect(await t.query(api.rooms.getRoomByName, { name: "paid-room" })).toMatchObject({
    status: "ok",
    room: { _id: roomId, name: "paid-room" },
  });
  expect(await t.mutation(api.rooms.recordRoomVisitByName, { name: "paid-room" })).toMatchObject({
    status: "ok",
    room: { _id: roomId, name: "paid-room" },
  });
  expect(await t.query(api.rooms.getRoomByName, { name: "missing-room" })).toEqual({
    status: "not_found",
  });

  await seed(t, "canceled");
  expect(await t.query(api.rooms.getRoomByName, { name: "paid-room" })).toEqual({
    status: "premium_required",
  });
  expect(await t.mutation(api.rooms.recordRoomVisitByName, { name: "paid-room" })).toEqual({
    status: "premium_required",
  });
  const roomError = await t
    .run((ctx) => requireRoomAction(ctx, roomId, "room:read"))
    .catch((error: unknown) => error);
  expect(roomError).toBeInstanceOf(ConvexError);
  expect((roomError as ConvexError<{ code: string; message: string }>).data).toEqual({
    code: PREMIUM_REQUIRED_ERROR_CODE,
    message: "Premium subscription required",
  });
});

test("unpaid accounts cannot create rooms or check out as guests", async () => {
  const t = billingTest();
  const user = vi.spyOn(authComponent, "getAuthUser").mockResolvedValue(host as never);
  const createError = await t.mutation(api.rooms.createRoom, {}).catch((error: unknown) => error);
  expect(createError).toBeInstanceOf(ConvexError);
  expect((createError as ConvexError<{ code: string; message: string }>).data).toEqual({
    code: PREMIUM_REQUIRED_ERROR_CODE,
    message: "Premium subscription required",
  });

  user.mockResolvedValue({ ...host, isAnonymous: true } as never);
  await expect(t.mutation(api.rooms.createRoom, {})).rejects.toThrow("Unauthorized");
  await expect(t.action(api.billing.checkout, {})).rejects.toThrow("Registered account required");

  // Unverified accounts cannot create rooms even with an active paid subscription.
  await seed(t, "active");
  user.mockResolvedValue({ ...host, emailVerified: false } as never);
  await expect(t.mutation(api.rooms.createRoom, {})).rejects.toThrow(
    "Verify your email before creating a room",
  );
});

test("new empty rooms expire after 24 hours and clean up their visits", async () => {
  const t = billingTest();
  await seed(t);
  vi.spyOn(authComponent, "getAuthUser").mockResolvedValue(host as never);
  vi.spyOn(presence, "listRoom").mockResolvedValue([]);
  vi.spyOn(presence, "removeRoom").mockResolvedValue(undefined as never);
  const { id } = await t.mutation(api.rooms.createRoom, { name: "expiry-test" });
  await t.run((ctx) =>
    ctx.db.insert("roomVisits", { room: id, user: "visitor", lastVisitedAt: now }),
  );
  for (const elapsed of [600_000, 86_400_000 - 600_000 - 1]) {
    await vi.advanceTimersByTimeAsync(elapsed);
    await t.finishInProgressScheduledFunctions();
    expect(await t.run((ctx) => ctx.db.get("rooms", id))).not.toBeNull();
  }
  await vi.advanceTimersByTimeAsync(1);
  await t.finishInProgressScheduledFunctions();
  expect(await t.run((ctx) => ctx.db.get("rooms", id))).toBeNull();
  expect(await t.run((ctx) => ctx.db.query("roomVisits").collect())).toEqual([]);
});

test("Stripe subscription lifecycle owns past_due grace, unpaid revocation, and period-end cancellation", async () => {
  const t = billingTest();
  await seed(t, "past_due");
  vi.spyOn(authComponent, "getAuthUser").mockResolvedValue(host as never);
  expect(await t.query(api.billing.status, {})).toMatchObject({
    premium: true,
    subscription: { status: "past_due", cancelAtPeriodEnd: false },
  });

  // Exhausted retries transition to unpaid or canceled and revoke room creation immediately.
  await seed(t, "unpaid");
  expect(await t.query(api.billing.status, {})).toMatchObject({
    premium: false,
    subscription: { status: "unpaid", cancelAtPeriodEnd: false },
  });
  await expect(t.mutation(api.rooms.createRoom, {})).rejects.toThrow(
    "Premium subscription required",
  );

  // Payment recovery returns the subscription to active.
  await seed(t, "active", host._id, host.email, {
    currentPeriodEnd: (now + 1000) / 1000,
    cancelAtPeriodEnd: true,
    cancelAt: (now + 1000) / 1000,
  });
  expect(await t.query(api.billing.status, {})).toMatchObject({
    premium: true,
    accessUntil: now + 1000,
    subscription: { status: "active", cancelAtPeriodEnd: true },
  });
  await seed(t, "canceled");
  expect(await t.query(api.billing.status, {})).toMatchObject({
    premium: false,
    accessUntil: 0,
    subscription: null,
  });
});

test("current-user returns validate registered, guest, absent and dashboard identities", async () => {
  const t = billingTest();
  const auth = vi.spyOn(authComponent, "getAuthUser");
  auth.mockResolvedValue({
    ...host,
    image: null,
    _creationTime: now,
    createdAt: now,
  } as never);
  expect(await t.query(api.auth.getCurrentUser, {})).toEqual({
    _id: host._id,
    name: "Host",
    email: host.email,
    image: null,
    emailVerified: true,
    isAnonymous: false,
    capabilities: ["room:list"],
  });
  await seed(t);
  expect((await t.query(api.auth.getCurrentUser, {}))?.capabilities).toEqual([
    "room:list",
    "room:create",
  ]);
  auth.mockResolvedValue({ _id: "guest", name: "Guest", isAnonymous: true } as never);
  expect(await t.query(api.auth.getCurrentUser, {})).toEqual({
    _id: "guest",
    name: "Guest",
    email: null,
    image: null,
    emailVerified: false,
    isAnonymous: true,
    capabilities: [],
  });
  auth.mockResolvedValue(null as never);
  expect(await t.query(api.auth.getCurrentUser, {})).toBeNull();
  auth.mockRejectedValue(new Error("ArgumentValidationError"));
  expect(
    await t
      .withIdentity({ subject: "dashboard", name: "Dashboard user" })
      .query(api.auth.getCurrentUser, {}),
  ).toEqual({
    _id: "dashboard",
    name: "Dashboard user",
    email: null,
    image: null,
    emailVerified: false,
    isAnonymous: false,
    capabilities: ["room:list"],
  });
});

test("webhook endpoint rejects missing or invalid Stripe signatures", async () => {
  const t = billingTest();
  vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_not_a_real_key");
  vi.stubEnv("STRIPE_WEBHOOK_SECRET", "whsec_test");
  expect((await t.fetch("/stripe/webhook", { method: "POST", body: "{}" })).status).toBe(400);
  expect(
    (
      await t.fetch("/stripe/webhook", {
        method: "POST",
        body: "{}",
        headers: { "stripe-signature": "invalid" },
      })
    ).status,
  ).toBe(400);
});

test("signed webhooks sync customer and subscription lifecycle through @convex-dev/stripe", async () => {
  const t = billingTest();
  vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_not_a_real_key");
  vi.stubEnv("STRIPE_WEBHOOK_SECRET", "whsec_test");
  vi.spyOn(authComponent, "getAuthUser").mockResolvedValue(host as never);

  const periodEnd = Math.floor((now + 30 * 86_400_000) / 1000);
  stripeResponses((url, method) => {
    if (url.pathname === "/v1/subscriptions/sub_live" && method === "GET") {
      return {
        id: "sub_live",
        customer: "cus_live",
        status: "active",
        cancel_at_period_end: false,
        cancel_at: null,
        metadata: { userId: host._id },
        items: {
          data: [{ quantity: 1, current_period_end: periodEnd, price: { id: "price_premium" } }],
        },
      };
    }
    throw new Error(`Unexpected Stripe request: ${method} ${url.pathname}`);
  });
  expect(
    (
      await postSignedWebhook(t, {
        id: "evt_customer_created",
        type: "customer.created",
        data: {
          object: {
            id: "cus_live",
            email: host.email,
            name: host.name,
            metadata: { userId: host._id },
          },
        },
      })
    ).status,
  ).toBe(200);

  expect(
    (
      await postSignedWebhook(t, {
        id: "evt_sub_created",
        type: "customer.subscription.created",
        data: {
          object: {
            id: "sub_live",
            customer: "cus_live",
            status: "active",
            cancel_at_period_end: false,
            cancel_at: null,
            metadata: { userId: host._id },
            items: {
              data: [
                { quantity: 1, current_period_end: periodEnd, price: { id: "price_premium" } },
              ],
            },
          },
        },
      })
    ).status,
  ).toBe(200);

  expect(await t.query(api.billing.status, {})).toEqual({
    premium: true,
    accessUntil: periodEnd * 1000,
    complimentary: false,
    hasBillingAccount: true,
    subscription: { status: "active", cancelAtPeriodEnd: false },
  });

  expect(
    (
      await postSignedWebhook(t, {
        id: "evt_sub_deleted",
        type: "customer.subscription.deleted",
        data: {
          object: {
            id: "sub_live",
            customer: "cus_live",
            status: "canceled",
            cancel_at_period_end: false,
            cancel_at: null,
            metadata: { userId: host._id },
            items: {
              data: [
                { quantity: 1, current_period_end: periodEnd, price: { id: "price_premium" } },
              ],
            },
          },
        },
      })
    ).status,
  ).toBe(200);

  expect(await t.query(api.billing.status, {})).toEqual({
    premium: false,
    accessUntil: 0,
    complimentary: false,
    hasBillingAccount: true,
    subscription: null,
  });

  // Deleted Stripe customers lose ownership metadata and stop exposing a billing account.
  expect(
    (
      await postSignedWebhook(t, {
        id: "evt_customer_deleted",
        type: "customer.deleted",
        data: { object: { id: "cus_live" } },
      })
    ).status,
  ).toBe(200);

  expect(await t.query(api.billing.status, {})).toEqual({
    premium: false,
    accessUntil: 0,
    complimentary: false,
    hasBillingAccount: false,
    subscription: null,
  });
});

test("delayed subscription webhooks cannot resurrect canceled Premium or undo newer status changes", async () => {
  const t = billingTest();
  vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_not_a_real_key");
  vi.stubEnv("STRIPE_WEBHOOK_SECRET", "whsec_test");
  vi.spyOn(authComponent, "getAuthUser").mockResolvedValue(host as never);

  const periodEnd = Math.floor((now + 30 * 86_400_000) / 1000);
  const subPayload = (id: string, status: string) => ({
    id,
    customer: "cus_order",
    status,
    cancel_at_period_end: false,
    cancel_at: null,
    metadata: { userId: host._id },
    items: {
      data: [{ quantity: 1, current_period_end: periodEnd, price: { id: "price_premium" } }],
    },
  });
  const liveStripeSubs: Record<string, ReturnType<typeof subPayload>> = {
    sub_order: subPayload("sub_order", "active"),
    sub_order_2: subPayload("sub_order_2", "unpaid"),
    sub_order_3: subPayload("sub_order_3", "active"),
    sub_order_4: subPayload("sub_order_4", "active"),
  };
  const installLiveStripeMock = () =>
    stripeResponses((url, method) => {
      if (url.pathname.startsWith("/v1/subscriptions/") && method === "GET") {
        const id = url.pathname.slice("/v1/subscriptions/".length);
        const sub = liveStripeSubs[id];
        if (sub) return sub;
      }
      throw new Error(`Unexpected Stripe request: ${method} ${url.pathname}`);
    });
  installLiveStripeMock();

  await postSignedWebhook(t, {
    id: "evt_cus",
    created: Math.floor(now / 1000),
    type: "customer.created",
    data: { object: { id: "cus_order", email: host.email, metadata: { userId: host._id } } },
  });
  await postSignedWebhook(t, {
    id: "evt_sub_active",
    created: Math.floor(now / 1000) + 10,
    type: "customer.subscription.created",
    data: { object: subPayload("sub_order", "active") },
  });
  liveStripeSubs.sub_order = subPayload("sub_order", "canceled");
  await postSignedWebhook(t, {
    id: "evt_sub_deleted",
    created: Math.floor(now / 1000) + 20,
    type: "customer.subscription.deleted",
    data: { object: subPayload("sub_order", "canceled") },
  });

  // Delayed older `active` update arrives after deletion; must NOT restore Premium or block repurchase.
  expect(
    (
      await postSignedWebhook(t, {
        id: "evt_sub_stale_active",
        created: Math.floor(now / 1000) + 15,
        type: "customer.subscription.updated",
        data: { object: subPayload("sub_order", "active") },
      })
    ).status,
  ).toBe(200);

  expect(await t.query(api.billing.status, {})).toEqual({
    premium: false,
    accessUntil: 0,
    complimentary: false,
    hasBillingAccount: true,
    subscription: null,
  });
  expect(
    (await t.query(components.stripe.public.getSubscription, { stripeSubscriptionId: "sub_order" }))
      ?.status,
  ).toBe("canceled");
  expect((await t.query(internal.billing.account, {})).hasNonTerminalSubscription).toBe(false);

  // A delayed non-terminal older event refreshes authoritative state from Stripe.
  await postSignedWebhook(t, {
    id: "evt_sub2_unpaid",
    created: Math.floor(now / 1000) + 40,
    type: "customer.subscription.updated",
    data: { object: subPayload("sub_order_2", "unpaid") },
  });
  expect(
    (
      await postSignedWebhook(t, {
        id: "evt_sub2_stale_active",
        created: Math.floor(now / 1000) + 30,
        type: "customer.subscription.updated",
        data: { object: subPayload("sub_order_2", "active") },
      })
    ).status,
  ).toBe(200);
  expect(await t.query(api.billing.status, {})).toMatchObject({
    premium: false,
    subscription: { status: "unpaid", cancelAtPeriodEnd: false },
  });

  // Same-second subscription updates in reverse order reconcile against Stripe.
  const sameSecond = Math.floor(now / 1000) + 60;
  await postSignedWebhook(t, {
    id: "evt_sub3_active",
    created: sameSecond,
    type: "customer.subscription.updated",
    data: { object: subPayload("sub_order_3", "active") },
  });
  expect(
    (
      await postSignedWebhook(t, {
        id: "evt_sub3_incomplete_same_sec",
        created: sameSecond,
        type: "customer.subscription.updated",
        data: { object: subPayload("sub_order_3", "incomplete") },
      })
    ).status,
  ).toBe(200);
  expect(await t.query(api.billing.status, {})).toMatchObject({
    premium: true,
    subscription: { status: "active", cancelAtPeriodEnd: false },
  });

  // An in-flight refresh that pauses while a newer webhook commits cannot overwrite the newer state.
  let releaseRetrieve!: () => void;
  let retrieveCall = 0;
  const retrieveStarted = new Promise<void>((resolve) => {
    const retrievePaused = new Promise<void>((resume) => {
      releaseRetrieve = resume;
    });
    vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_not_a_real_key");
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request) => {
        const url = new URL(
          typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
        );
        if (url.pathname === "/v1/subscriptions/sub_order_3") {
          retrieveCall += 1;
          if (retrieveCall === 1) {
            resolve();
            await retrievePaused;
            return new Response(JSON.stringify(subPayload("sub_order_3", "past_due")), {
              status: 200,
              headers: { "content-type": "application/json" },
            });
          }
          return new Response(JSON.stringify(subPayload("sub_order_3", "unpaid")), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        throw new Error(`Unexpected Stripe request: ${url.pathname}`);
      }),
    );
  });

  const staleWebhookPromise = postSignedWebhook(t, {
    id: "evt_sub3_stale_past_due",
    created: sameSecond - 5,
    type: "customer.subscription.updated",
    data: { object: subPayload("sub_order_3", "past_due") },
  });
  await retrieveStarted;

  // Newer unpaid webhook finishes while the stale refresh is still awaiting Stripe.
  expect(
    (
      await postSignedWebhook(t, {
        id: "evt_sub3_newer_unpaid",
        created: sameSecond + 20,
        type: "customer.subscription.updated",
        data: { object: subPayload("sub_order_3", "unpaid") },
      })
    ).status,
  ).toBe(200);

  releaseRetrieve();
  expect((await staleWebhookPromise).status).toBe(200);

  expect(await t.query(api.billing.status, {})).toMatchObject({
    premium: false,
    subscription: { status: "unpaid", cancelAtPeriodEnd: false },
  });

  // Same-second active -> unpaid -> intermediate newer active -> replay active while Stripe fails:
  // all keep access revoked because every non-terminal webhook reconciles against Stripe.
  installLiveStripeMock();
  const replaySecond = Math.floor(now / 1000) + 120;
  await postSignedWebhook(t, {
    id: "evt_sub4_active",
    created: replaySecond,
    type: "customer.subscription.updated",
    data: { object: subPayload("sub_order_4", "active") },
  });
  liveStripeSubs.sub_order_4 = subPayload("sub_order_4", "unpaid");
  await postSignedWebhook(t, {
    id: "evt_sub4_unpaid",
    created: replaySecond,
    type: "customer.subscription.updated",
    data: { object: subPayload("sub_order_4", "unpaid") },
  });
  expect(await t.query(api.billing.status, {})).toMatchObject({
    premium: false,
    subscription: { status: "unpaid", cancelAtPeriodEnd: false },
  });

  // Intermediate `active` event created strictly after the earlier webhook cannot undo the unpaid refresh.
  expect(
    (
      await postSignedWebhook(t, {
        id: "evt_sub4_intermediate_active",
        created: replaySecond + 5,
        type: "customer.subscription.updated",
        data: { object: subPayload("sub_order_4", "active") },
      })
    ).status,
  ).toBe(200);
  expect(await t.query(api.billing.status, {})).toMatchObject({
    premium: false,
    subscription: { status: "unpaid", cancelAtPeriodEnd: false },
  });
  await expect(t.mutation(api.rooms.createRoom, {})).rejects.toThrow(
    "Premium subscription required",
  );

  // Replay the first event while Stripe retrieval pauses and then fails: access stays revoked throughout.
  let failReplayRetrieve!: () => void;
  const replayRetrieveStarted = new Promise<void>((resolve) => {
    const paused = new Promise<void>((resume) => {
      failReplayRetrieve = resume;
    });
    vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_not_a_real_key");
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request) => {
        const url = new URL(
          typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
        );
        if (url.pathname === "/v1/subscriptions/sub_order_4") {
          resolve();
          await paused;
          return new Response(
            JSON.stringify({ error: { type: "api_error", message: "Stripe unavailable" } }),
            {
              status: 400,
              headers: { "content-type": "application/json" },
            },
          );
        }
        throw new Error(`Unexpected Stripe request: ${url.pathname}`);
      }),
    );
  });
  const replayFailedPromise = postSignedWebhook(t, {
    id: "evt_sub4_active",
    created: replaySecond,
    type: "customer.subscription.updated",
    data: { object: subPayload("sub_order_4", "active") },
  });
  await replayRetrieveStarted;
  expect(await t.query(api.billing.status, {})).toMatchObject({
    premium: false,
    subscription: { status: "unpaid", cancelAtPeriodEnd: false },
  });
  await expect(t.mutation(api.rooms.createRoom, {})).rejects.toThrow(
    "Premium subscription required",
  );
  failReplayRetrieve();
  expect((await replayFailedPromise).status).toBe(500);
  expect(await t.query(api.billing.status, {})).toMatchObject({
    premium: false,
    subscription: { status: "unpaid", cancelAtPeriodEnd: false },
  });
  await expect(t.mutation(api.rooms.createRoom, {})).rejects.toThrow(
    "Premium subscription required",
  );

  // Between the Stripe component's initial write and guard creation, an unguarded active row
  // is treated as incomplete and must not permit room creation before Stripe confirms it.
  await t.mutation(components.stripe.private.handleSubscriptionUpdated, {
    stripeSubscriptionId: "sub_unguarded_first",
    stripeCustomerId: "cus_order",
    status: "active",
    currentPeriodEnd: periodEnd,
    cancelAtPeriodEnd: false,
    priceId: "price_premium",
    metadata: { userId: host._id },
  });
  expect(await t.query(api.billing.status, {})).toMatchObject({
    premium: false,
    subscription: { status: "unpaid", cancelAtPeriodEnd: false },
  });
  await expect(t.mutation(api.rooms.createRoom, {})).rejects.toThrow(
    "Premium subscription required",
  );

  // Scheduled cancellation via cancel_at === current_period_end with cancel_at_period_end: false
  // preserves the component's cancelAtPeriodEnd derivation in the confirmed guard snapshot.
  stripeResponses((url, method) => {
    if (url.pathname === "/v1/subscriptions/sub_cancel_at" && method === "GET") {
      return {
        ...subPayload("sub_cancel_at", "active"),
        cancel_at_period_end: false,
        cancel_at: periodEnd,
      };
    }
    throw new Error(`Unexpected Stripe request: ${method} ${url.pathname}`);
  });
  expect(
    (
      await postSignedWebhook(t, {
        id: "evt_sub_cancel_at",
        created: replaySecond + 30,
        type: "customer.subscription.updated",
        data: {
          object: {
            ...subPayload("sub_cancel_at", "active"),
            cancel_at_period_end: false,
            cancel_at: periodEnd,
          },
        },
      })
    ).status,
  ).toBe(200);
  expect(await t.query(api.billing.status, {})).toMatchObject({
    premium: true,
    accessUntil: periodEnd * 1000,
    subscription: { status: "active", cancelAtPeriodEnd: true },
  });
});

test("checkout deduplicates concurrent attempts, reuses open Managed Payments sessions, and blocks live subscriptions", async () => {
  const t = billingTest();
  vi.spyOn(authComponent, "getAuthUser").mockResolvedValue(host as never);

  const calls: Array<{
    pathname: string;
    method: string;
    body: string;
    idempotencyKey: string | null;
  }> = [];
  const openSessions: Array<Record<string, unknown>> = [];
  const liveSubscriptions: Array<Record<string, unknown>> = [];
  const createdByKey = new Map<string, Record<string, unknown>>();
  let nextSession = 1;

  stripeResponses((url, method, body, headers) => {
    const idempotencyKey = headers.get("idempotency-key");
    calls.push({ pathname: url.pathname, method, body, idempotencyKey });
    if (url.pathname === "/v1/customers" && method === "POST") {
      return { id: "cus_new", email: host.email, name: host.name, metadata: { userId: host._id } };
    }
    if (url.pathname === "/v1/checkout/sessions" && method === "GET") {
      return { data: openSessions, has_more: false };
    }
    if (url.pathname === "/v1/subscriptions" && method === "GET") {
      return { data: liveSubscriptions, has_more: false };
    }
    if (url.pathname === "/v1/checkout/sessions" && method === "POST") {
      if (idempotencyKey && createdByKey.has(idempotencyKey)) {
        return createdByKey.get(idempotencyKey);
      }
      const created = {
        id: `cs_test_${nextSession++}`,
        url: `https://checkout.stripe.com/c/pay/cs_test_${nextSession - 1}`,
        status: "open",
        metadata: { partyroomPremium: "v1", userId: host._id },
        managed_payments: { enabled: true },
      };
      if (idempotencyKey) createdByKey.set(idempotencyKey, created);
      return created;
    }
    if (url.pathname.endsWith("/expire") && method === "POST") {
      return { id: url.pathname.split("/")[4], status: "expired" };
    }
    throw new Error(`Unexpected Stripe request: ${method} ${url.pathname}`);
  });

  // Two concurrent attempts before either Checkout completes share the same idempotency key and session.
  const [first, second] = await Promise.all([
    t.action(api.billing.checkout, {}),
    t.action(api.billing.checkout, {}),
  ]);
  expect(first).toEqual({
    sessionId: "cs_test_1",
    url: "https://checkout.stripe.com/c/pay/cs_test_1",
  });
  expect(second).toEqual(first);

  const createSessionCalls = calls.filter(
    (c) => c.pathname === "/v1/checkout/sessions" && c.method === "POST",
  );
  expect(createSessionCalls).toHaveLength(2);
  expect(createSessionCalls[0]!.idempotencyKey).toBe("partyroom-checkout-cus_new-first");
  expect(createSessionCalls[1]!.idempotencyKey).toBe("partyroom-checkout-cus_new-first");

  const sessionParams = new URLSearchParams(createSessionCalls[0]!.body);
  expect(sessionParams.get("customer")).toBe("cus_new");
  expect(sessionParams.get("mode")).toBe("subscription");
  expect(sessionParams.get("line_items[0][price]")).toBe("price_premium");
  expect(sessionParams.get("line_items[0][quantity]")).toBe("1");
  expect(sessionParams.get("managed_payments[enabled]")).toBe("true");
  expect(sessionParams.get("subscription_data[metadata][userId]")).toBe(host._id);
  expect(sessionParams.get("success_url")).toBe(
    "https://partyroom.example/app/settings?billing=success",
  );
  expect(sessionParams.get("cancel_url")).toBe(
    "https://partyroom.example/app/settings?billing=canceled",
  );

  // Subsequent attempt while cs_test_1 is open reuses it without creating another session.
  openSessions.push({
    id: "cs_test_1",
    url: "https://checkout.stripe.com/c/pay/cs_test_1",
    status: "open",
    metadata: { partyroomPremium: "v1" },
    managed_payments: { enabled: true },
  });
  const reused = await t.action(api.billing.checkout, {});
  expect(reused).toEqual(first);
  expect(
    calls.filter((c) => c.pathname === "/v1/checkout/sessions" && c.method === "POST"),
  ).toHaveLength(2);

  // An open unmanaged session is expired and replaced with a Managed Payments session.
  openSessions[0] = {
    id: "cs_legacy",
    url: "https://checkout.stripe.com/c/pay/cs_legacy",
    status: "open",
    metadata: { partyroomPremium: "v1" },
    managed_payments: { enabled: false },
  };
  const replaced = await t.action(api.billing.checkout, {});
  expect(replaced.sessionId).toBe("cs_test_2");
  expect(calls.some((c) => c.pathname === "/v1/checkout/sessions/cs_legacy/expire")).toBe(true);

  // A live non-terminal subscription in Stripe blocks a second Checkout even before webhook sync.
  liveSubscriptions.push({
    id: "sub_live_unsynced",
    status: "active",
    items: { data: [{ price: { id: "price_premium" } }] },
  });
  await expect(t.action(api.billing.checkout, {})).rejects.toThrow(
    "Manage your existing Premium subscription in the billing portal",
  );

  // Local non-terminal and active subscriptions also block Checkout without hitting Stripe.
  liveSubscriptions.length = 0;
  const callsBeforeLocalGuard = calls.length;
  await seed(t, "unpaid", host._id, host.email, {
    stripeCustomerId: "cus_new",
    stripeSubscriptionId: "sub_unpaid",
    currentPeriodEnd: (now + 86_400_000) / 1000,
  });
  await expect(t.action(api.billing.checkout, {})).rejects.toThrow(
    "Manage your existing Premium subscription in the billing portal",
  );
  await seed(t, "active", host._id, host.email, {
    stripeCustomerId: "cus_new",
    stripeSubscriptionId: "sub_unpaid",
    currentPeriodEnd: (now + 86_400_000) / 1000,
  });
  await expect(t.action(api.billing.checkout, {})).rejects.toThrow("Premium is already active");
  expect(calls).toHaveLength(callsBeforeLocalGuard);
});

test("deleted Stripe customer followed by repurchase resolves the replacement customer for access and portal", async () => {
  const t = billingTest();
  vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_not_a_real_key");
  vi.stubEnv("STRIPE_WEBHOOK_SECRET", "whsec_test");
  vi.spyOn(authComponent, "getAuthUser").mockResolvedValue(host as never);

  // Initial customer is created and later deleted in Stripe (leaving a scrubbed row indexed by userId).
  await seed(t, "canceled");
  expect(
    (
      await postSignedWebhook(t, {
        id: "evt_delete_old",
        type: "customer.deleted",
        data: { object: { id: "cus_host" } },
      })
    ).status,
  ).toBe(200);
  // A delayed customer.updated for the deleted customer must not resurrect it or block repurchase.
  expect(
    (
      await postSignedWebhook(t, {
        id: "evt_stale_update_old",
        type: "customer.updated",
        data: {
          object: {
            id: "cus_host",
            email: host.email,
            name: host.name,
            metadata: { userId: host._id },
          },
        },
      })
    ).status,
  ).toBe(200);
  expect(await t.run((ctx) => getBillingCustomer(ctx, host))).toBeNull();
  expect(await t.query(api.billing.status, {})).toMatchObject({
    premium: false,
    hasBillingAccount: false,
    subscription: null,
  });

  const customerKeys: Array<string | null> = [];
  let portalCustomer = "";
  let createdCustomerCount = 0;
  stripeResponses((url, method, body, headers) => {
    if (url.pathname === "/v1/customers" && method === "POST") {
      customerKeys.push(headers.get("idempotency-key"));
      createdCustomerCount += 1;
      const id = createdCustomerCount === 1 ? "cus_replacement_1" : "cus_replacement_2";
      return {
        id,
        email: host.email,
        name: host.name,
        metadata: { userId: host._id },
      };
    }
    if (url.pathname === "/v1/checkout/sessions" && method === "GET") {
      return { data: [], has_more: false };
    }
    if (url.pathname === "/v1/subscriptions" && method === "GET") {
      return { data: [], has_more: false };
    }
    if (url.pathname === "/v1/checkout/sessions" && method === "POST") {
      return {
        id: `cs_replacement_${createdCustomerCount}`,
        url: `https://checkout.stripe.com/c/pay/cs_replacement_${createdCustomerCount}`,
        status: "open",
        managed_payments: { enabled: true },
      };
    }
    if (url.pathname === "/v1/billing_portal/sessions" && method === "POST") {
      portalCustomer = new URLSearchParams(body).get("customer") ?? "";
      return { url: "https://billing.stripe.com/p/session/replacement" };
    }
    if (url.pathname === "/v1/subscriptions/sub_replacement" && method === "GET") {
      return {
        id: "sub_replacement",
        customer: "cus_replacement_2",
        status: "active",
        cancel_at_period_end: false,
        cancel_at: null,
        metadata: { userId: host._id },
        items: {
          data: [
            {
              quantity: 1,
              current_period_end: Math.floor((now + 30 * 86_400_000) / 1000),
              price: { id: "price_premium" },
            },
          ],
        },
      };
    }
    throw new Error(`Unexpected Stripe request: ${method} ${url.pathname}`);
  });

  // First repurchase creates cus_replacement_1 with key v1, then user abandons Checkout without subscribing.
  expect(await t.action(api.billing.checkout, {})).toEqual({
    sessionId: "cs_replacement_1",
    url: "https://checkout.stripe.com/c/pay/cs_replacement_1",
  });
  expect(customerKeys).toEqual([`create_customer_${host._id}-v1`]);
  expect((await t.run((ctx) => getBillingCustomer(ctx, host)))?.stripeCustomerId).toBe(
    "cus_replacement_1",
  );

  // Deleting cus_replacement_1 advances the generation to v2 (and replaying the webhook stays at v2).
  expect(
    (
      await postSignedWebhook(t, {
        id: "evt_delete_replacement_1",
        type: "customer.deleted",
        data: { object: { id: "cus_replacement_1", metadata: { userId: host._id } } },
      })
    ).status,
  ).toBe(200);
  expect(
    (
      await postSignedWebhook(t, {
        id: "evt_delete_replacement_1_replay",
        type: "customer.deleted",
        data: { object: { id: "cus_replacement_1", metadata: { userId: host._id } } },
      })
    ).status,
  ).toBe(200);

  // Second repurchase after two deletions uses a fresh key (v2) and creates cus_replacement_2.
  expect(await t.action(api.billing.checkout, {})).toEqual({
    sessionId: "cs_replacement_2",
    url: "https://checkout.stripe.com/c/pay/cs_replacement_2",
  });
  expect(customerKeys).toEqual([
    `create_customer_${host._id}-v1`,
    `create_customer_${host._id}-v2`,
  ]);
  expect((await t.run((ctx) => getBillingCustomer(ctx, host)))?.stripeCustomerId).toBe(
    "cus_replacement_2",
  );

  // Webhook syncs the new active subscription on cus_replacement_2; status and portal resolve cus_replacement_2.
  const periodEnd = Math.floor((now + 30 * 86_400_000) / 1000);
  expect(
    (
      await postSignedWebhook(t, {
        id: "evt_sub_replacement",
        type: "customer.subscription.created",
        data: {
          object: {
            id: "sub_replacement",
            customer: "cus_replacement_2",
            status: "active",
            cancel_at_period_end: false,
            cancel_at: null,
            metadata: { userId: host._id },
            items: {
              data: [
                { quantity: 1, current_period_end: periodEnd, price: { id: "price_premium" } },
              ],
            },
          },
        },
      })
    ).status,
  ).toBe(200);

  expect(await t.query(api.billing.status, {})).toEqual({
    premium: true,
    accessUntil: periodEnd * 1000,
    complimentary: false,
    hasBillingAccount: true,
    subscription: { status: "active", cancelAtPeriodEnd: false },
  });
  expect(await t.action(api.billing.portal, {})).toEqual({
    url: "https://billing.stripe.com/p/session/replacement",
  });
  expect(portalCustomer).toBe("cus_replacement_2");

  // Concurrent customer.updated restoring email between processEvent scrub and recordCustomerDeleted
  // is re-scrubbed atomically when recordCustomerDeleted commits, so a replacement is not shadowed.
  await t.mutation(components.stripe.private.handleCustomerDeleted, {
    stripeCustomerId: "cus_replacement_2",
  });
  await t.mutation(components.stripe.private.handleCustomerUpdated, {
    stripeCustomerId: "cus_replacement_2",
    email: host.email,
    name: host.name,
    metadata: { userId: host._id },
  });
  await t.mutation(internal.billing.rescrubDeletedCustomer, {
    stripeCustomerId: "cus_replacement_2",
    userId: host._id,
  });
  await t.mutation(internal.billing.recordCustomerDeleted, {
    stripeCustomerId: "cus_replacement_2",
    userId: host._id,
  });
  expect(
    (
      await t.query(components.stripe.public.getCustomer, {
        stripeCustomerId: "cus_replacement_2",
      })
    )?.email,
  ).toBeUndefined();
  await t.mutation(components.stripe.public.createOrUpdateCustomer, {
    stripeCustomerId: "cus_replacement_3",
    email: host.email,
    name: host.name,
    metadata: { userId: host._id },
  });
  expect((await t.run((ctx) => getBillingCustomer(ctx, host)))?.stripeCustomerId).toBe(
    "cus_replacement_3",
  );
});

test("portal opens Customer Portal for owned accounts and rejects accounts without billing history", async () => {
  const t = billingTest();
  vi.spyOn(authComponent, "getAuthUser").mockResolvedValue(host as never);
  await expect(t.action(api.billing.portal, {})).rejects.toThrow("No billing account found");

  await seed(t, "canceled");
  let portalBody = "";
  stripeResponses((url, method, body) => {
    if (url.pathname === "/v1/billing_portal/sessions" && method === "POST") {
      portalBody = body;
      return { url: "https://billing.stripe.com/p/session/test" };
    }
    throw new Error(`Unexpected Stripe request: ${method} ${url.pathname}`);
  });

  expect(await t.action(api.billing.portal, {})).toEqual({
    url: "https://billing.stripe.com/p/session/test",
  });
  const params = new URLSearchParams(portalBody);
  expect(params.get("customer")).toBe("cus_host");
  expect(params.get("return_url")).toBe("https://partyroom.example/app/settings");
});

test("media requests reject unauthenticated callers and unpaid hosts", async () => {
  const t = billingTest();
  const roomId = await t.run((ctx) =>
    ctx.db.insert("rooms", {
      owner: host._id,
      name: "unpaid-room",
      memberPermissions: defaultRoomMemberPermissions,
    }),
  );
  const user = vi.spyOn(authComponent, "getAuthUser");
  user.mockRejectedValue(new Error("Unauthenticated"));
  await expect(
    t.action(api.media.actions.requestMedia, { roomId, url: "https://example.com/song" }),
  ).rejects.toThrow("Unauthenticated");
  user.mockResolvedValue(host as never);
  await expect(
    t.action(api.media.actions.requestMedia, { roomId, url: "https://example.com/song" }),
  ).rejects.toThrow("Premium subscription required");
  expect(await t.run((ctx) => ctx.db.query("mediaJobs").take(1))).toEqual([]);
});

test("media creation rechecks host access after the action's earlier authorization", async () => {
  const t = billingTest();
  await seed(t);
  vi.spyOn(authComponent, "getAuthUser").mockResolvedValue(host as never);
  const roomId = await t.run((ctx) =>
    ctx.db.insert("rooms", {
      owner: host._id,
      name: "revoked-room",
      memberPermissions: defaultRoomMemberPermissions,
    }),
  );
  expect(await t.query(internal.media.jobs.authorizeRequest, { roomId })).toBe(host._id);
  await seed(t, "canceled");
  await expect(
    t.mutation(internal.media.jobs.request, {
      roomId,
      requestedBy: host._id,
      requestKey: "request",
      encryptedSource: "ciphertext",
      sourceIv: "iv",
    }),
  ).rejects.toThrow("Premium subscription required");
  expect(await t.run((ctx) => ctx.db.query("mediaJobs").take(1))).toEqual([]);
});

test("billing UI exposes only owned or verified complimentary accounts, and keeps canceled history manageable", async () => {
  const t = billingTest();
  vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_not_a_real_key");
  const user = vi.spyOn(authComponent, "getAuthUser").mockResolvedValue(host as never);
  expect(await t.query(api.billing.status, {})).toMatchObject({
    premium: false,
    complimentary: false,
    hasBillingAccount: false,
    subscription: null,
  });

  await t.mutation(internal.billing.importEarlyAccess, {
    recipients: [{ email: host.email }],
    expectedLivemode: false,
  });
  user.mockResolvedValue({ ...host, emailVerified: false } as never);
  expect(await t.query(api.billing.status, {})).toMatchObject({
    premium: false,
    complimentary: false,
    hasBillingAccount: false,
    subscription: null,
  });
  user.mockResolvedValue(host as never);
  expect(await t.query(api.billing.status, {})).toMatchObject({
    premium: true,
    complimentary: true,
    hasBillingAccount: false,
    subscription: null,
  });
  // If a paid subscription coexists with a complimentary grant (active or unpaid), status exposes both.
  await seed(t, "active");
  expect(await t.query(api.billing.status, {})).toMatchObject({
    premium: true,
    complimentary: true,
    hasBillingAccount: true,
    subscription: { status: "active", cancelAtPeriodEnd: false },
  });
  await seed(t, "unpaid");
  expect(await t.query(api.billing.status, {})).toMatchObject({
    premium: true,
    complimentary: true,
    hasBillingAccount: true,
    subscription: { status: "unpaid", cancelAtPeriodEnd: false },
  });
  await t.mutation(internal.billing.revokeEarlyAccess, { email: host.email });
  await seed(t, "canceled");
  expect(await t.query(api.billing.status, {})).toMatchObject({
    premium: false,
    complimentary: false,
    hasBillingAccount: true,
    subscription: null,
  });
  user.mockResolvedValue({ ...host, isAnonymous: true } as never);
  expect(await t.query(api.billing.status, {})).toMatchObject({
    premium: false,
    complimentary: false,
    hasBillingAccount: false,
    subscription: null,
  });
});

test("unverified accounts cannot start Checkout or make any Stripe requests", async () => {
  const t = billingTest();
  const user = vi.spyOn(authComponent, "getAuthUser");
  const fetch = stripeResponses(() => {
    throw new Error("Unexpected Stripe request");
  });
  for (const emailVerified of [false, undefined]) {
    user.mockResolvedValue({ ...host, emailVerified } as never);
    await expect(t.action(api.billing.checkout, {})).rejects.toThrow("Verify your email");
    expect(fetch).not.toHaveBeenCalled();
    expect(
      await t.query(components.stripe.public.getCustomerByUserId, { userId: host._id }),
    ).toBeNull();
  }
  await seed(t, "canceled");
  user.mockResolvedValue({ ...host, emailVerified: false } as never);
  await expect(t.action(api.billing.checkout, {})).rejects.toThrow("Verify your email");
  expect(fetch).not.toHaveBeenCalled();
});
