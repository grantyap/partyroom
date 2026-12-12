<script lang="ts">
	import { page } from "$app/state";
	import { Button } from "#lib/components/ui/button/index.js";
	import { Field, FieldDescription, FieldGroup } from "#lib/components/ui/field/index.js";
	import * as Form from "#lib/components/ui/form/index.js";
	import { Input } from "#lib/components/ui/input/index.js";
	import { cn } from "#lib/utils.js";
	import type { HTMLAttributes } from "svelte/elements";
	import type { SuperForm } from "sveltekit-superforms";
	import type { Infer } from "zod";
	import type { loginSchema } from "./form-schema";

	let {
		class: className,
		form,
		...restProps
	}: HTMLAttributes<HTMLDivElement> & {
		form: SuperForm<Infer<typeof loginSchema>>;
	} = $props();

	// svelte-ignore state_referenced_locally
	const { form: formData, errors, message, enhance } = form;

	const errorMessages = $derived([$message ?? undefined, $errors._errors].filter((v) => !!v));

	const signUpURL = $derived.by(() => {
		const to = page.url.searchParams.get("to") || "";
		return to ? `/sign-up?to=${encodeURIComponent(to)}` : "/sign-up";
	});
</script>

<div class={cn("flex flex-col gap-6", className)} {...restProps}>
	<form method="POST" use:enhance>
		<FieldGroup class="gap-5">
			<Form.Field {form} name="email">
				<Form.Control>
					{#snippet children({ props })}
						<Form.Label>Email</Form.Label>
						<Input
							{...props}
							type="email"
							placeholder="you@example.com"
							autocomplete="email"
							bind:value={$formData.email}
						/>
					{/snippet}
				</Form.Control>
				<Form.FieldErrors />
			</Form.Field>
			<Form.Field {form} name="password">
				<Form.Control>
					{#snippet children({ props })}
						<Form.Label>Password</Form.Label>
						<Input
							{...props}
							type="password"
							required
							autocomplete="current-password"
							bind:value={$formData.password}
						/>
					{/snippet}
				</Form.Control>
				<Form.FieldErrors />
			</Form.Field>
			<Field>
				{#if errorMessages.length > 0}
					<p role="alert" class="text-sm text-destructive">
						{errorMessages.join(", ")}
					</p>
				{/if}
				<Button type="submit" class="h-12 rounded-full">Log in</Button>
				<FieldDescription class="mt-2 text-center [&>a]:font-semibold [&>a]:text-primary">
					Don't have an account? <a href={signUpURL}>Sign up</a>
				</FieldDescription>
			</Field>
		</FieldGroup>
	</form>
</div>
