<script lang="ts">
	import { authRedirect } from "#lib/auth-redirect.js";
	import { goto } from "$app/navigation";
	import { page } from "$app/state";
	import { authClient } from "#lib/auth-client.js";
	import AuthLayout from "#lib/components/auth/auth-layout.svelte";
	import { signUpSchema } from "#lib/components/auth/form-schema.js";
	import SignupForm from "#lib/components/auth/signup-form.svelte";
	import { setMessage, superForm } from "sveltekit-superforms";
	import { zod4 } from "sveltekit-superforms/adapters";
	import type { PageProps } from "./$types";

	const { data }: PageProps = $props();

	// svelte-ignore state_referenced_locally
	const form = superForm(data.form, {
		validators: zod4(signUpSchema),
		SPA: true,
		onUpdate: async ({ form }) => {
			if (!form.valid) {
				return;
			}

			const { fullName, email, password } = form.data;

			const result = await authClient.signUp.email(
				{
					name: fullName,
					email,
					password,
					callbackURL: "/app?verification=success",
				},
				{
					onError: ({ error }) => {
						setMessage(form, error.message);
					},
				},
			);

			if (result.data) {
				const target = authRedirect(page.url.searchParams.get("to"));
				await goto(target).catch(() => goto("/app"));
			}
		},
		resetForm: false,
	});
</script>

<AuthLayout title="Create your account">
	<SignupForm {form} />
</AuthLayout>
