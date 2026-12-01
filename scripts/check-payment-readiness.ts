import Stripe from "stripe";

export const billingEvents = [
  "customer.created",
  "customer.updated",
  "customer.deleted",
  "customer.subscription.created",
  "customer.subscription.updated",
  "customer.subscription.deleted",
  "checkout.session.completed",
  "invoice.created",
  "invoice.finalized",
  "invoice.updated",
  "invoice.paid",
  "invoice.payment_failed",
];

type Check = {
  name: string;
  status: "CONFIGURED" | "VERIFIED" | "FAILED" | "UNVERIFIED";
  detail: string;
};

/** Read-only: configuration checks cannot prove delivery or mutate Dashboard settings. */
export async function checkPaymentReadiness(
  settings: Record<string, string | undefined>,
  mode: "live" | "sandbox",
  fetcher: typeof fetch = fetch,
) {
  const checks: Check[] = [];
  const add = (name: string, status: Check["status"], detail: string) =>
    checks.push({ name, status, detail });
  const required = [
    "STRIPE_SECRET_KEY",
    "STRIPE_WEBHOOK_SECRET",
    "STRIPE_PREMIUM_PRICE_ID",
    "RESEND_API_KEY",
    "RESEND_FROM_EMAIL",
    "RESEND_WEBHOOK_SECRET",
  ];
  for (const name of required)
    add(
      name,
      settings[name] ? "CONFIGURED" : "FAILED",
      settings[name] ? "Present; value redacted." : "Set this in the target backend environment.",
    );
  let origin: URL | undefined;
  try {
    origin = new URL(settings.PUBLIC_CONVEX_SITE_URL ?? settings.CONVEX_SITE_ORIGIN ?? "");
    if (
      origin.protocol !== "https:" ||
      origin.pathname !== "/" ||
      origin.username ||
      origin.password ||
      origin.search ||
      origin.hash
    )
      throw new Error();
    add(
      "Webhook origin",
      "CONFIGURED",
      "HTTPS origin present; delivery still requires verification.",
    );
  } catch {
    add(
      "Webhook origin",
      "FAILED",
      "Set PUBLIC_CONVEX_SITE_URL to the public HTTPS Convex HTTP origin.",
    );
    origin = undefined;
  }
  if (settings.RESEND_TEST_MODE !== "false")
    add(
      "Email sending mode",
      "FAILED",
      "Set RESEND_TEST_MODE=false to deliver verification/reset links to real test inboxes.",
    );
  else add("Email sending mode", "CONFIGURED", "Real-recipient mode enabled; delivery unverified.");
  const live = mode === "live";
  const matchingKey = new RegExp(`^(sk|rk)_${live ? "live" : "test"}_`).test(
    settings.STRIPE_SECRET_KEY ?? "",
  );
  add(
    "Stripe key mode",
    matchingKey ? "CONFIGURED" : "FAILED",
    matchingKey ? `Matches requested ${mode} mode.` : `Supply a key for requested ${mode} mode.`,
  );
  if (matchingKey && settings.STRIPE_PREMIUM_PRICE_ID) {
    const stripe = new Stripe(settings.STRIPE_SECRET_KEY!, {
      httpClient: Stripe.createFetchHttpClient(fetcher),
      maxNetworkRetries: 0,
      timeout: 10_000,
    });
    try {
      const price = await stripe.prices.retrieve(settings.STRIPE_PREMIUM_PRICE_ID, {
        expand: ["product"],
      });
      const product =
        typeof price.product === "object" && price.product && !price.product.deleted
          ? price.product
          : null;
      const valid =
        price.active &&
        Boolean(product?.active) &&
        price.livemode === live &&
        price.currency === "usd" &&
        price.unit_amount === 499 &&
        price.billing_scheme !== "tiered" &&
        price.transform_quantity == null &&
        price.custom_unit_amount == null &&
        price.recurring?.interval === "month" &&
        price.recurring.interval_count === 1 &&
        price.recurring.usage_type === "licensed";
      add(
        "Premium price",
        valid ? "VERIFIED" : "FAILED",
        valid
          ? "Active USD 4.99 monthly licensed fixed price on an active product matches UI and mode."
          : "Use an active USD 499-cent untransformed monthly licensed recurring price on an active product in the requested mode.",
      );
      const taxCode = product?.tax_code;
      const hasTaxCode = typeof taxCode === "string" ? taxCode.length > 0 : Boolean(taxCode?.id);
      const explicitTaxBehavior =
        price.tax_behavior === "inclusive" || price.tax_behavior === "exclusive";
      add(
        "Premium tax configuration",
        hasTaxCode && explicitTaxBehavior ? "VERIFIED" : "FAILED",
        hasTaxCode && explicitTaxBehavior
          ? `Product tax code is set and price tax_behavior is ${price.tax_behavior}; confirm Managed Payments eligibility and displayed pricing.`
          : "Assign an eligible tax code to the Premium product and set an explicit price tax_behavior (inclusive or exclusive).",
      );
    } catch {
      add(
        "Premium price",
        "FAILED",
        "Unable to read price; check the key permissions, price ID, and Stripe availability.",
      );
    }
    try {
      const configurations = await stripe.billingPortal.configurations.list({
        active: true,
        is_default: true,
        limit: 1,
      });
      const portal = configurations.data[0];
      const features = portal?.features;
      const valid =
        portal?.livemode === live &&
        features?.payment_method_update.enabled &&
        features.invoice_history.enabled &&
        features.subscription_cancel.enabled &&
        features.subscription_cancel.mode === "at_period_end" &&
        !features.subscription_update.enabled;
      add(
        "Customer portal",
        valid ? "VERIFIED" : "FAILED",
        valid
          ? "Default portal supports invoices, payment updates, period-end cancellation; plan/quantity changes disabled."
          : "Configure the default portal for invoices, payment updates and period-end cancellation; disable subscription updates.",
      );
    } catch {
      add(
        "Customer portal",
        "FAILED",
        "Unable to read portal; check portal-read permission and Stripe availability.",
      );
    }
    if (origin) {
      try {
        let endpoint: Stripe.WebhookEndpoint | undefined;
        for await (const candidate of stripe.webhookEndpoints.list({ limit: 100 })) {
          const events = candidate.enabled_events ?? [];
          const hasAllEvents =
            events.includes("*") || billingEvents.every((event) => events.includes(event));
          if (
            candidate.url === new URL("/stripe/webhook", origin).href &&
            candidate.status === "enabled" &&
            candidate.livemode === live &&
            hasAllEvents
          ) {
            endpoint = candidate;
            break;
          }
        }
        const valid = Boolean(endpoint);
        add(
          "Stripe webhook destination",
          valid ? "VERIFIED" : "FAILED",
          valid
            ? "Enabled destination matches origin, mode and required events; delivery unverified."
            : "Configure an enabled /stripe/webhook destination with all required events.",
        );
        add(
          "Webhook API version",
          endpoint?.api_version === Stripe.API_VERSION ? "VERIFIED" : "UNVERIFIED",
          endpoint?.api_version === Stripe.API_VERSION
            ? "Destination version matches the installed SDK."
            : "Confirm the destination/account API version matches the installed Stripe SDK.",
        );
      } catch {
        add(
          "Stripe webhook destination",
          "FAILED",
          "Unable to inspect destinations; check webhook-read permission and Stripe availability.",
        );
      }
    }
  }
  if (settings.RESEND_API_KEY && settings.RESEND_FROM_EMAIL) {
    try {
      const address =
        settings.RESEND_FROM_EMAIL.match(/<([^>]+)>/)?.[1] ?? settings.RESEND_FROM_EMAIL;
      const domain = address.trim().split("@")[1]?.toLowerCase();
      let after: string | undefined;
      let verified = false;
      let restricted = false;
      let authFailed = false;
      while (true) {
        const url = new URL("https://api.resend.com/domains");
        url.searchParams.set("limit", "100");
        if (after) url.searchParams.set("after", after);
        const response = await fetcher(url.href, {
          headers: { Authorization: `Bearer ${settings.RESEND_API_KEY}` },
          signal: AbortSignal.timeout(10_000),
        });
        if (response.status === 403 || response.status === 401) {
          const body = (await response.json().catch(() => null)) as { name?: unknown } | null;
          const errorName = typeof body?.name === "string" ? body.name : null;
          if (
            (response.status === 401 && errorName === "restricted_api_key") ||
            (response.status === 403 && errorName === "invalid_permission")
          ) {
            restricted = true;
          } else {
            authFailed = true;
          }
          break;
        }
        if (!response.ok) throw new Error();
        const result = (await response.json()) as {
          data?: Array<{
            id?: string;
            name: string;
            status: string;
            capabilities?: { sending?: string; receiving?: string };
          }>;
          has_more?: boolean;
        };
        const page = result.data ?? [];
        if (
          domain &&
          page.some(
            (item) =>
              item.name.toLowerCase() === domain &&
              item.status === "verified" &&
              item.capabilities?.sending === "enabled",
          )
        ) {
          verified = true;
          break;
        }
        const nextAfter = page[page.length - 1]?.id;
        if (!result.has_more || !nextAfter || nextAfter === after) break;
        after = nextAfter;
      }
      if (restricted) {
        add(
          "Email sender domain",
          "UNVERIFIED",
          "Sending-only keys may not list domains; verify the sender domain in Resend Dashboard.",
        );
      } else if (authFailed) {
        add(
          "Email sender domain",
          "FAILED",
          "Resend rejected the API key; confirm it is active and not suspended or invalid.",
        );
      } else {
        add(
          "Email sender domain",
          verified ? "VERIFIED" : "FAILED",
          verified
            ? "Sender domain is verified; inbox delivery unverified."
            : "Verify the configured sender domain in Resend.",
        );
      }
    } catch {
      add(
        "Email sender domain",
        "FAILED",
        "Unable to inspect sender domain; check Resend availability and configuration.",
      );
    }
  }
  add(
    "Managed Payments",
    "UNVERIFIED",
    "Confirm Partyroom Premium eligibility, Dashboard enablement, and a sandbox Checkout session with managed_payments.enabled=true and Link as merchant of record.",
  );
  add(
    "Signed webhook delivery",
    "UNVERIFIED",
    "Run the sandbox acceptance walkthrough; confirm Stripe and Resend signed events reach this backend. Secret presence and URL reachability do not prove delivery.",
  );
  add(
    "Renewal retries",
    "UNVERIFIED",
    "Confirm Dashboard retries keep failed renewals past_due for seven days before marking them unpaid or canceled, and test failure, expiry, and recovery using a sandbox test clock.",
  );
  add(
    "Verification/reset delivery",
    "UNVERIFIED",
    "Verify both links in a designated inbox; disable email link/open tracking.",
  );
  return checks;
}

if (import.meta.main) {
  const mode = process.argv[2];
  if (mode !== "live" && mode !== "sandbox") {
    console.error(
      "Usage: bun --env-file /path/to/target.env scripts/check-payment-readiness.ts live|sandbox",
    );
    process.exitCode = 1;
  } else {
    const checks = await checkPaymentReadiness(process.env, mode);
    for (const check of checks) console.log(`${check.status}: ${check.name} — ${check.detail}`);
    process.exitCode = checks.some((check) => check.status === "FAILED")
      ? 1
      : checks.some((check) => check.status === "UNVERIFIED")
        ? 2
        : 0;
  }
}
