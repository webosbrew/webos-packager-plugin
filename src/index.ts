import { createHash } from 'crypto';

import { Compilation, sources } from 'webpack';
import type { Compiler, Configuration } from 'webpack';

import { AssetHookPlugin, AssetPlugin } from './asset-hook';
import type {
	FlavoredConfig,
	HOCDefinition,
	Namespace,
	PackageMetadata,
	PackagerOptions,
	Plugin,
	WebpackArgv,
	WebpackEnvironment,
} from './declarations';
import { IPKBuilder } from './ipk';

export type { FlavoredConfig } from './declarations';

class AssetPackagerPlugin extends AssetPlugin {
	protected pluginName = 'AssetPackagerPlugin';

	private readonly hooks: AssetHookPlugin[] = [];

	public constructor(
		private readonly options: PackagerOptions | null,
		private readonly metadata: PackageMetadata,
	) {
		super(Compilation.PROCESS_ASSETS_STAGE_OPTIMIZE_TRANSFER);
	}

	public register(hook: AssetHookPlugin) {
		this.hooks.push(hook);
	}

	protected async hook(compilation: Compilation) {
		if (compilation.getErrors().length) {
			return;
		}

		const builder = new IPKBuilder(this.metadata);
		for (const { namespace, assets } of this.hooks) {
			if (!assets) {
				return;
			}
			builder.addEntries(namespace, assets);
		}

		const { id, version, architecture = 'all' } = this.metadata;
		const filename = this.options?.filename ?? `${id}_${version}_${architecture}.ipk`;
		const buffer = await builder.buffer();

		compilation.emitAsset(filename, new sources.RawSource(buffer));

		if (this.options?.emitManifest) {
			const sha256 = createHash('sha256').update(buffer).digest('hex');

			compilation.emitAsset(
				`${this.metadata.id}.manifest.json`,
				this.createManifestAsset({
					ipkUrl: filename,
					ipkHash: { sha256 },
				}),
			);
		}
	}

	private createManifestAsset(fileInfo: { ipkUrl: string; ipkHash: { sha256: string } }) {
		if (!this.options?.emitManifest) {
			throw new TypeError('createManifestAsset: type guard');
		}

		const { id, version } = this.metadata;
		const {
			type = 'web',
			title,
			description: appDescription,
			iconUrl,
			sourceUrl: sourceUri,
			rootRequired = false,
		} = this.options.manifest;

		const manifest = {
			id,
			version,
			type,
			title,
			appDescription,
			iconUrl,
			sourceUri,
			rootRequired,
			...fileInfo,
		};

		return new sources.RawSource(JSON.stringify(manifest, null, '\t'));
	}
}

export class WebOSPackagerPlugin implements Plugin {
	private readonly packager: AssetPackagerPlugin;
	private readonly hook: AssetHookPlugin;

	public constructor(options: PackageMetadata & PackagerOptions & Namespace) {
		this.packager = new AssetPackagerPlugin(options, options);
		this.hook = new AssetHookPlugin(options);

		this.packager.register(this.hook);
	}

	public apply(compiler: Compiler) {
		this.packager.apply(compiler);
		this.hook.apply(compiler);
	}
}

export const hoc =
	<E extends object = Record<never, never>>(definition: HOCDefinition) =>
	(...argv: [WebpackEnvironment<E>, WebpackArgv<E>]) => {
		const invoke = (config: FlavoredConfig): Configuration & { id: string } => {
			const resolved = typeof config === 'function' ? config(...argv) : config;

			return Object.defineProperty(
				{ ...resolved, id: resolved.id, plugins: resolved.plugins?.slice() },
				'id',
				{ enumerable: false },
			);
		};

		const packager = new AssetPackagerPlugin(definition.options ?? null, {
			id: definition.id,
			version: definition.version,
			architecture: definition.architecture,
		});

		const app = invoke(definition.app);
		const hook = new AssetHookPlugin({ id: app.id, type: 'app' });

		app.plugins ??= [];
		app.plugins.push(packager, hook);

		packager.register(hook);

		const services = definition.services?.map(invoke) ?? [];
		const names = new Set([app, ...services].map(config => config.name));
		const dependencies = new Set(app.dependencies);

		for (const svc of services) {
			if (svc.name === undefined) {
				svc.name = svc.id;
				let suffix = 1;
				while (names.has(svc.name)) {
					svc.name = `${svc.id}-${suffix}`;
					suffix++;
				}
				names.add(svc.name);
			}

			dependencies.add(svc.name);

			const hook = new AssetHookPlugin({ id: svc.id, type: 'service' }, true);

			svc.plugins ??= [];
			svc.plugins.push(hook);

			packager.register(hook);
		}
		if (services.length) {
			app.dependencies = [...dependencies];
		}

		return [app, ...services];
	};
