<script lang="ts">
	import { page } from "$app/state";
	import { Button } from "#lib/components/ui/button/index.js";
	import * as Field from "#lib/components/ui/field/index.js";
	import * as Form from "#lib/components/ui/form/index.js";
	import { Input } from "#lib/components/ui/input/index.js";
	import { cn } from "#lib/utils.js";
	import type { HTMLAttributes } from "svelte/elements";
	import { type SuperForm } from "sveltekit-superforms";
	import type { Infer } from "zod";
	import type { signUpSchema } from "./form-schema";

	let {
		form,
		class: className,
		...restProps
	}: HTMLAttributes<HTMLDivElement> & {
		form: SuperForm<Infer<typeof signUpSchema>>;
	} = $props();

	// svelte-ignore state_referenced_locally
	const { form: formData, errors, message, enhance } = form;

	const errorMessages = $derived([$message ?? undefined, $errors._errors].filter((v) => !!v));

	const loginURL = $derived.by(() => {
		const to = page.url.searchParams.get("to") || "";
		return to ? `/login?to=${encodeURIComponent(to)}` : "/login";
	});
</script>

<div class={cn("flex flex-col gap-6", className)} {...restProps}>
	<form method="POST" use:enhance>
		<Field.Group class="gap-5">
			<Form.Field {form} name="fullName">
				<Form.Control>
					{#snippet children({ props })}
						<Form.Label>Full Name</Form.Label>
						<Input
							{...props}
							type="text"
							placeholder="Your name"
							required
							autocomplete="name"
							bind:value={$formData.fullName}
						/>
					{/snippet}
				</Form.Control>
				<Form.FieldErrors />
			</Form.Field>
			<Form.Field {form} name="email">
				<Form.Control>
					{#snippet children({ props })}
						<Form.Label>Email</Form.Label>
						<Input
							{...props}
							type="email"
							placeholder="you@example.com"
							required
							autocomplete="email"
							bind:value={$formData.email}
						/>
					{/snippet}
				</Form.Control>
				<Form.FieldErrors />
			</Form.Field>
			<Field.Field>
				<Field.Field class="grid gap-5 sm:grid-cols-2 md:grid-cols-1 lg:grid-cols-2">
					<Form.Field {form} name="password">
						<Form.Control>
							{#snippet children({ props })}
								<Form.Label>Password</Form.Label>
								<Input
									{...props}
									type="password"
									required
									autocomplete="new-password"
									bind:value={$formData.password}
								/>
							{/snippet}
						</Form.Control>
						<Form.FieldErrors />
					</Form.Field>
					<Form.Field {form} name="confirmPassword">
						<Form.Control>
							{#snippet children({ props })}
								<Form.Label>Confirm Password</Form.Label>
								<Input
									{...props}
									type="password"
									required
									autocomplete="new-password"
									bind:value={$formData.confirmPassword}
								/>
							{/snippet}
						</Form.Control>
						<Form.FieldErrors />
					</Form.Field>
				</Field.Field>
			</Field.Field>
			<Field.Field>
				{#if errorMessages.length > 0}
					<ul role="alert">
						{#each errorMessages as error}
							<li class="text-sm text-destructive">
								{error}
							</li>
						{/each}
					</ul>
				{/if}
				<Button type="submit" class="h-12 rounded-full">Create account</Button>
				<Field.Description class="mt-2 text-center [&>a]:font-semibold [&>a]:text-primary">
					Already have an account? <a href={loginURL}>Log in</a>
				</Field.Description>
			</Field.Field>
		</Field.Group>
	</form>
</div>
