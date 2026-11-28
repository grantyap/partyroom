import { expect, test } from "bun:test";
import Stripe from "stripe";
import { billingEvents, checkPaymentReadiness } from "./check-payment-readiness";

const settings = {
  STRIPE_SECRET_KEY: "rk_test_redacted",
  STRIPE_WEBHOOK_SECRET: "whsec_redacted",
  STRIPE_PREMIUM_PRICE_ID: "price_test",
  RESEND_API_KEY: "re_redacted",
  RESEND_FROM_EMAIL: "Partyroom <accounts@example.com>",
  RESEND_WEBHOOK_SECRET: "whsec_email_redacted",
  RESEND_TEST_MODE: "false",
  PUBLIC_CONVEX_SITE_URL: "https://convex.example.com",
};
function respond(
  wrong = false,
  usageType: "licensed" | "metered" = "licensed",
  transformQuantity: { divide_by: number; round: "up" | "down" } | null = null,
  productActive = true,
): typeof fetch {
  return (async (input: string | URL | Request, options: RequestInit) => {
    expect(options.method ?? "GET").toBe("GET");
    const url = new URL(
      typeof input === "string" ? input : input instanceof URL ? input : input.url,
    );
    if (url.pathname.startsWith("/v1/prices/")) {
      expect(url.searchParams.get("expand[0]")).toBe("product");
      return Response.json({
        active: true,
        livemode: false,
        currency: "usd",
        unit_amount: wrong ? 999 : 499,
        transform_quantity: transformQuantity,
        tax_behavior: wrong ? "unspecified" : "exclusive",
        product: {
          id: "prod_test",
          object: "product",
          active: productActive,
          tax_code: wrong ? null : "txcd_10000000",
        },
        recurring: { interval: "month", interval_count: 1, usage_type: usageType },
      });
    }
    if (url.pathname.includes("configurations"))
      return Response.json({
        data: [
          {
            livemode: false,
            features: {
              payment_method_update: { enabled: true },
              invoice_history: { enabled: true },
              subscription_cancel: { enabled: true, mode: "at_period_end" },
              subscription_update: { enabled: wrong },
            },
          },
        ],
      });
    if (url.pathname.includes("webhook_endpoints"))
      return Response.json({
        data: [
          {
            url: "https://convex.example.com/stripe/webhook",
            status: "enabled",
            livemode: false,
            enabled_events: wrong ? [] : billingEvents,
            api_version: Stripe.API_VERSION,
          },
        ],
      });
    if (url.hostname === "api.resend.com")
      return Response.json({
        data: [
          {
            id: "dom_verified",
            name: "example.com",
            status: "verified",
            capabilities: { sending: "enabled", receiving: "disabled" },
          },
        ],
        has_more: false,
      });
    throw new Error("Unexpected request");
  }) as typeof fetch;
}

test("valid configuration is read-only and never claims that delivery has been verified", async () => {
  const checks = await checkPaymentReadiness(settings, "sandbox", respond());
  expect(checks.filter((check) => check.status === "FAILED")).toEqual([]);
  expect(checks.find((check) => check.name === "Premium price")?.status).toBe("VERIFIED");
  expect(checks.find((check) => check.name === "Premium tax configuration")?.status).toBe(
    "VERIFIED",
  );
  expect(checks.find((check) => check.name === "Managed Payments")?.status).toBe("UNVERIFIED");
  expect(checks.find((check) => check.name === "Signed webhook delivery")?.status).toBe(
    "UNVERIFIED",
  );
  for (const secret of [
    settings.STRIPE_SECRET_KEY,
    settings.STRIPE_WEBHOOK_SECRET,
    settings.RESEND_API_KEY,
    settings.RESEND_WEBHOOK_SECRET,
  ])
    expect(JSON.stringify(checks)).not.toContain(secret);
});

test("missing settings, wrong mode, wrong price, unsafe portal and missing events fail readiness", async () => {
  expect(
    (await checkPaymentReadiness({}, "live", respond())).filter(
      (check) => check.status === "FAILED",
    ).length,
  ).toBeGreaterThan(5);
  expect(
    (await checkPaymentReadiness(settings, "live", respond())).find(
      (check) => check.name === "Stripe key mode",
    )?.status,
  ).toBe("FAILED");
  const checks = await checkPaymentReadiness(settings, "sandbox", respond(true));
  for (const name of [
    "Premium price",
    "Premium tax configuration",
    "Customer portal",
    "Stripe webhook destination",
  ])
    expect(checks.find((check) => check.name === name)?.status).toBe("FAILED");
});

test("metered, quantity-transformed, or archived-product prices fail readiness", async () => {
  const metered = await checkPaymentReadiness(settings, "sandbox", respond(false, "metered"));
  expect(metered.find((check) => check.name === "Premium price")?.status).toBe("FAILED");
  expect(metered.find((check) => check.name === "Premium tax configuration")?.status).toBe(
    "VERIFIED",
  );
  const transformed = await checkPaymentReadiness(
    settings,
    "sandbox",
    respond(false, "licensed", { divide_by: 10, round: "down" }),
  );
  expect(transformed.find((check) => check.name === "Premium price")?.status).toBe("FAILED");
  expect(transformed.find((check) => check.name === "Premium tax configuration")?.status).toBe(
    "VERIFIED",
  );
  const archived = await checkPaymentReadiness(
    settings,
    "sandbox",
    respond(false, "licensed", null, false),
  );
  expect(archived.find((check) => check.name === "Premium price")?.status).toBe("FAILED");
  expect(archived.find((check) => check.name === "Premium tax configuration")?.status).toBe(
    "VERIFIED",
  );
});

test("sender domain verification follows Resend pagination, requires sending enabled, and webhook checks skip incomplete endpoints", async () => {
  const fetcher = respond();
  const pagedChecks = await checkPaymentReadiness(settings, "sandbox", (async (input, options) => {
    const url = new URL(
      typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
    );
    if (url.pathname.includes("webhook_endpoints")) {
      if (!url.searchParams.get("starting_after")) {
        return Response.json({
          data: [
            {
              id: "we_partial",
              url: "https://convex.example.com/stripe/webhook",
              status: "enabled",
              livemode: false,
              enabled_events: ["customer.created"],
              api_version: Stripe.API_VERSION,
            },
          ],
          has_more: true,
        });
      }
      expect(url.searchParams.get("starting_after")).toBe("we_partial");
      return Response.json({
        data: [
          {
            id: "we_complete",
            url: "https://convex.example.com/stripe/webhook",
            status: "enabled",
            livemode: false,
            enabled_events: billingEvents,
            api_version: Stripe.API_VERSION,
          },
        ],
        has_more: false,
      });
    }
    if (url.hostname === "api.resend.com") {
      expect(url.searchParams.get("limit")).toBe("100");
      if (!url.searchParams.get("after")) {
        return Response.json({
          data: [
            {
              id: "dom_1",
              name: "other.example.net",
              status: "verified",
              capabilities: { sending: "enabled", receiving: "disabled" },
            },
          ],
          has_more: true,
        });
      }
      expect(url.searchParams.get("after")).toBe("dom_1");
      return Response.json({
        data: [
          {
            id: "dom_2",
            name: "example.com",
            status: "verified",
            capabilities: { sending: "enabled", receiving: "disabled" },
          },
        ],
        has_more: false,
      });
    }
    return fetcher(input, options);
  }) as typeof fetch);
  expect(pagedChecks.filter((check) => check.status === "FAILED")).toEqual([]);
  expect(pagedChecks.find((check) => check.name === "Stripe webhook destination")?.status).toBe(
    "VERIFIED",
  );
  expect(pagedChecks.find((check) => check.name === "Email sender domain")?.status).toBe(
    "VERIFIED",
  );

  // A verified receiving-only Resend domain (capabilities.sending === "disabled") must fail.
  const receiveOnlyChecks = await checkPaymentReadiness(settings, "sandbox", (async (
    input,
    options,
  ) =>
    String(input).includes("api.resend.com")
      ? Response.json({
          data: [
            {
              id: "dom_recv_only",
              name: "example.com",
              status: "verified",
              capabilities: { sending: "disabled", receiving: "enabled" },
            },
          ],
          has_more: false,
        })
      : fetcher(input, options)) as typeof fetch);
  expect(receiveOnlyChecks.find((check) => check.name === "Email sender domain")?.status).toBe(
    "FAILED",
  );
});

test("upstream failures are redacted; restricted email keys leave domain checks unverified while suspended or invalid keys fail", async () => {
  const failed = await checkPaymentReadiness(settings, "sandbox", (async () => {
    throw new Error("sensitive-upstream-detail");
  }) as unknown as typeof fetch);
  expect(failed.some((check) => check.status === "FAILED")).toBe(true);
  expect(JSON.stringify(failed)).not.toContain("sensitive-upstream-detail");
  const fetcher = respond();
  for (const restricted of [
    { status: 401, body: { name: "restricted_api_key", message: "Send-only key" } },
    { status: 403, body: { name: "invalid_permission", message: "Missing domains scope" } },
  ]) {
    const checks = await checkPaymentReadiness(settings, "sandbox", (async (input, options) =>
      String(input).includes("api.resend.com")
        ? Response.json(restricted.body, { status: restricted.status })
        : fetcher(input, options)) as typeof fetch);
    expect(checks.find((check) => check.name === "Email sender domain")?.status).toBe("UNVERIFIED");
  }
  for (const blocked of [
    { status: 403, body: { name: "suspended_api_key", message: "Key suspended" } },
    { status: 403, body: { name: "restricted_api_key", message: "Key inactive" } },
    { status: 401, body: { name: "validation_error", message: "Invalid API key" } },
  ]) {
    const checks = await checkPaymentReadiness(settings, "sandbox", (async (input, options) =>
      String(input).includes("api.resend.com")
        ? Response.json(blocked.body, { status: blocked.status })
        : fetcher(input, options)) as typeof fetch);
    expect(checks.find((check) => check.name === "Email sender domain")?.status).toBe("FAILED");
    expect(JSON.stringify(checks)).not.toContain(blocked.body.message);
  }
});
