import { ConvexError } from "convex/values";

export const PREMIUM_REQUIRED_ERROR_CODE = "PREMIUM_REQUIRED";

export function isPremiumRequiredError(error: unknown): boolean {
	if (!(error instanceof Error)) return false;
	const data =
		error instanceof ConvexError
			? error.data
			: "data" in error
				? (error as { data?: unknown }).data
				: undefined;
	if (
		typeof data === "object" &&
		data !== null &&
		"code" in data &&
		(data as { code?: unknown }).code === PREMIUM_REQUIRED_ERROR_CODE
	) {
		return true;
	}
	return data === PREMIUM_REQUIRED_ERROR_CODE;
}
