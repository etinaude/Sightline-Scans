<script lang="ts">
	// The foot of the Scans page: what Sightline Scans is, its code, and who makes it.
	import { AUTHOR, PROFILES, REPO } from '#lib/site.ts';
</script>

<footer>
	<div class="about">
		<p class="name">
			<img src="/favicon.svg" alt="" width="28" height="28" />Sightline Scans
		</p>
		<p>An open-source lidar rig and toolkit: scan a place, map it, and share it in 3D.</p>
		<p class="links">
			<a href={REPO} target="_blank" rel="noopener">Code on GitHub</a>
			<a href="{REPO}#-install" target="_blank" rel="noopener">Build your own</a>
			<a href="{REPO}/issues" target="_blank" rel="noopener">Report a problem</a>
		</p>
	</div>
	<div class="by">
		<p>Made by <a href={AUTHOR.site} target="_blank" rel="noopener">{AUTHOR.name}</a></p>
		<ul aria-label="{AUTHOR.name} elsewhere">
			{#each PROFILES as p (p.label)}
				<li>
					<a href={p.url} target="_blank" rel="noopener me" title={p.label} aria-label={p.label}>
						<svg viewBox="0 0 24 24" aria-hidden="true"><path d={p.icon} /></svg>
					</a>
				</li>
			{/each}
		</ul>
		<p class="licence">Free software under the GPL-3.0</p>
	</div>
</footer>

<style lang="scss">
	@use 'variables' as *;
	@use 'mixins' as *;

	footer {
		display: flex;
		flex-wrap: wrap;
		justify-content: space-between;
		gap: 24px 48px;
		margin-top: 56px;
		padding: 28px 0 8px;
		border-top: 1px solid $line;
		color: $muted;
		font-size: 13px;
		line-height: 1.5;

		p {
			margin: 0;
		}

		@include phone {
			flex-direction: column;
			align-items: center;
			text-align: center;
			margin-top: 40px;
		}
	}

	.about {
		display: grid;
		gap: 6px;
		max-width: 420px;
	}

	.name {
		display: flex;
		align-items: center;
		gap: 10px;
		color: $text;
		font-size: 16px;
		font-weight: 600;

		@include phone {
			justify-content: center;
		}
	}

	.links {
		display: flex;
		flex-wrap: wrap;
		gap: 4px 18px;
		margin-top: 4px !important;

		@include phone {
			justify-content: center;
		}
	}

	a {
		color: $text;
		text-decoration: none;

		&:hover {
			color: $accent-l;
		}
	}

	.by {
		display: grid;
		justify-items: end;
		align-content: start;
		gap: 8px;

		@include phone {
			justify-items: center;
		}
	}

	ul {
		display: flex;
		gap: 4px;
		margin: 0;
		padding: 0;
		list-style: none;

		a {
			display: grid;
			place-items: center;
			width: 36px;
			height: 36px;
			border-radius: 50%;
			color: $muted;

			&:hover {
				color: $text;
				background: $button;
			}
		}

		svg {
			width: 19px;
			height: 19px;
			fill: none;
			stroke: currentColor;
			stroke-width: 1.7;
			stroke-linecap: round;
			stroke-linejoin: round;
		}
	}

	.licence {
		font-size: 12px;
	}
</style>
