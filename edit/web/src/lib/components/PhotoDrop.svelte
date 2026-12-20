<script lang="ts">
	// A photo, or room for one: click it to choose one, or drop one on it; Remove takes it away.
	let {
		photo,
		label,
		alt,
		busy = false,
		disabled = false,
		onchoose,
		onremove
	}: {
		photo: string | null; // its URL
		label: string; // what the file picker is for
		alt: string;
		busy?: boolean; // a chosen photo is being made smaller
		disabled?: boolean;
		onchoose: (file: File | undefined) => void;
		onremove: () => void;
	} = $props();

	let over = $state(false); // a file dragged over it
	let off = $derived(disabled || busy);
</script>

<div class="photo">
	<label
		class="drop"
		class:over
		class:empty={!photo}
		class:off
		title={photo ? 'Click or drop a photo to change it' : undefined}
		ondragover={(e) => {
			// Taken even when off: else the browser opens the file, leaving the editor.
			e.preventDefault();
			if (!off) over = true;
			else if (e.dataTransfer) e.dataTransfer.dropEffect = 'none';
		}}
		ondragleave={() => (over = false)}
		ondrop={(e) => {
			e.preventDefault();
			e.stopPropagation();
			over = false;
			if (!off) onchoose(e.dataTransfer?.files[0]);
		}}
	>
		{#if photo}
			<img src={photo} {alt} />
		{:else}
			<span>{busy ? 'Making it smaller…' : 'Drop a photo here, or click to choose'}</span>
		{/if}
		<input
			type="file"
			accept="image/*"
			aria-label={label}
			disabled={off}
			onchange={(e) => {
				const f = e.currentTarget.files?.[0];
				e.currentTarget.value = '';
				onchoose(f);
			}}
		/>
	</label>
	{#if photo}<button class="remove" {disabled} onclick={onremove}>Remove</button>{/if}
</div>

<style lang="scss">
	@use 'variables' as *;
	@use 'mixins' as *;

	.photo {
		position: relative;
		margin-top: 10px;
	}

	.drop {
		display: block;
		border: 1px solid $line;
		border-radius: $radius;
		overflow: hidden;
		cursor: pointer;
		transition: border-color 0.15s;

		&.empty {
			border: 1.5px dashed #4a5464;
			height: 96px;
			display: flex;
			align-items: center;
			justify-content: center;
			padding: 0 12px;
			color: $muted;
			font-size: 13px;
			text-align: center;
		}

		&.over,
		&:hover:not(.off) {
			border-color: $accent;
		}

		&.off {
			cursor: default;
		}

		&:focus-within {
			@include focus-ring;
		}

		input {
			@include visually-hidden;
		}

		img {
			display: block;
			width: 100%;
			max-height: 260px;
			object-fit: cover;
		}
	}

	.remove {
		position: absolute;
		top: 8px;
		right: 8px;
		padding: 3px 10px;
		font-size: 12px;
		background: rgba(13, 16, 20, 0.88);
	}
</style>
