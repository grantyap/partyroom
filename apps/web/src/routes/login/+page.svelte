<script lang="ts">
	import { authRedirect } from "#lib/auth-redirect.js";
	import { goto } from "$app/navigation";
	import { page } from "$app/state";
	import { authClient } from "#lib/auth-client.js";
	import AuthLayout from "#lib/components/auth/auth-layout.svelte";
	import { loginSchema } from "#lib/components/auth/form-schema.js";
	import LoginForm from "#lib/components/auth/login-form.svelte";
	import { setMessage, superForm } from "sveltekit-superforms";
	import { zod4 } from "sveltekit-superforms/adapters";
	import type { PageProps } from "./$types";

	const { data }: PageProps = $props();

	// svelte-ignore state_referenced_locally
	const form = superForm(data.form, {
		validators: zod4(loginSchema),
		SPA: true,
		onUpdate: async ({ form }) => {
			if (!form.valid) {
				return;
			}

			const { email, password } = form.data;
			const result = await authClient.signIn.email(
				{
					email,
					password,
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

<AuthLayout title="Welcome back">
	<LoginForm {form} />
</AuthLayout>
