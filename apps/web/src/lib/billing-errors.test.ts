import { describe, expect, test } from "bun:test";
import { ConvexError } from "convex/values";
import { isPremiumRequiredError, PREMIUM_REQUIRED_ERROR_CODE } from "./billing-errors.js";

describe("isPremiumRequiredError", () => {
	test("matches structured ConvexError data even when error messages are redacted", () => {
		const error = new ConvexError({
			code: PREMIUM_REQUIRED_ERROR_CODE,
			message: "Premium subscription required",
		});
		expect(isPremiumRequiredError(error)).toBe(true);

		const redacted = Object.assign(new Error("Server Error"), {
			data: { code: PREMIUM_REQUIRED_ERROR_CODE },
		});
		expect(isPremiumRequiredError(redacted)).toBe(true);
		expect(isPremiumRequiredError(new ConvexError(PREMIUM_REQUIRED_ERROR_CODE))).toBe(true);
	});

	test("rejects generic errors and unrelated ConvexErrors", () => {
		expect(isPremiumRequiredError(new Error("Server Error"))).toBe(false);
		expect(isPremiumRequiredError(new Error("Premium subscription required"))).toBe(false);
		expect(isPremiumRequiredError(new ConvexError({ code: "OTHER" }))).toBe(false);
		expect(isPremiumRequiredError(null)).toBe(false);
		expect(isPremiumRequiredError({ data: { code: PREMIUM_REQUIRED_ERROR_CODE } })).toBe(false);
	});
});
