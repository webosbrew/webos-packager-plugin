import { Compilation } from 'webpack';
import type { Compiler } from 'webpack';

import type { Namespace, Plugin } from './declarations';

export abstract class AssetPlugin implements Plugin {
	protected abstract readonly pluginName: string;

	protected constructor(private readonly stage: number) {}

	protected abstract hook(compilation: Compilation): Promise<void> | void;

	public apply(compiler: Compiler) {
		compiler.hooks.thisCompilation.tap(this.pluginName, compilation => {
			compilation.hooks.processAssets.tapPromise(
				{
					name: this.pluginName,
					stage: this.stage,
				},
				async () => await this.hook(compilation),
			);
		});
	}
}

export class AssetHookPlugin extends AssetPlugin {
	protected pluginName = 'AssetHookPlugin';

	public assets?: Record<string, Buffer>;

	public constructor(
		public readonly namespace: Namespace,
		private readonly separateCompiler = false,
	) {
		super(Compilation.PROCESS_ASSETS_STAGE_SUMMARIZE);
	}

	public apply(compiler: Compiler) {
		if (!this.separateCompiler) {
			return super.apply(compiler);
		}

		compiler.hooks.afterCompile.tap(this.pluginName, compilation => {
			if (compilation.compiler === compiler) {
				this.hook(compilation);
			}
		});
	}

	protected hook(compilation: Compilation) {
		this.assets = compilation.getErrors().length
			? undefined
			: Object.fromEntries(
					compilation
						.getAssets()
						.filter(asset => !asset.info.hotModuleReplacement)
						.map(asset => [asset.name, asset.source.buffer()]),
				);
	}
}
