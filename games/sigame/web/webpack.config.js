const fs = require('fs');
const path = require('path');
const webpack = require('webpack');
const HtmlWebPackPlugin = require("html-webpack-plugin");
const { CleanWebpackPlugin } = require('clean-webpack-plugin');
const WorkboxPlugin = require('workbox-webpack-plugin');

// Showbase build (`--env showbase=true`): the client runs inside a Showbase game room page.
// No Workbox/service worker, no config entry chunk (a plain config.js is emitted instead),
// and the SDKs of SIGame online services, Firebase and SignalR are replaced by stubs that
// throw, so no code path can reach those services. The room page is served with
// `script-src 'self'; style-src 'self'`, so scripts are files loaded with defer after the
// session module, and styles are extracted into .css files by webpack's built-in CSS support
// (experiments.css) instead of style-loader's <style> elements.
const showbaseStub = name => path.resolve(__dirname, 'src', 'showbase', 'stubs', name);
const emojiPickerLoader = mode => ({ loader: path.resolve(__dirname, 'src', 'showbase', 'build', 'emoji-picker-loader.js'), options: { mode } });

const showbaseAliases = {
	'firebase/app$': showbaseStub('firebase-app.js'),
	'firebase/analytics$': showbaseStub('firebase-analytics.js'),
	'@microsoft/signalr$': showbaseStub('signalr.js'),
	'@microsoft/signalr-protocol-msgpack$': showbaseStub('signalr-msgpack.js'),
	'sicontent-client$': showbaseStub('service-client.js'),
	'sistorage-client$': showbaseStub('service-client.js'),
	'sistatistics-client$': showbaseStub('service-client.js'),
	'appregistry-client$': showbaseStub('service-client.js'),
	'accountservice-client$': showbaseStub('service-client.js'),
	'openai$': showbaseStub('service-client.js'),
};

/** Emits a file from disk into the output as is (used for the Showbase config.js). */
class EmitRawFilePlugin {
	constructor(source, target) {
		this.source = source;
		this.target = target;
	}

	apply(compiler) {
		compiler.hooks.thisCompilation.tap('EmitRawFilePlugin', compilation => {
			compilation.hooks.processAssets.tap(
				{ name: 'EmitRawFilePlugin', stage: webpack.Compilation.PROCESS_ASSETS_STAGE_ADDITIONAL },
				() => {
					compilation.fileDependencies.add(this.source);
					// minimized: true keeps Terser away, so the file stays readable and editable
					compilation.emitAsset(this.target, new webpack.sources.RawSource(fs.readFileSync(this.source)), { minimized: true });
				}
			);
		});
	}
}

const getTauriAppVersion = () => {
	const tauriConfigPath = path.resolve(__dirname, 'tauri', 'src-tauri', 'tauri.conf.json');

	if (fs.existsSync(tauriConfigPath)) {
		const tauriConfig = JSON.parse(fs.readFileSync(tauriConfigPath, 'utf8'));

		if (typeof tauriConfig.version === 'string' && tauriConfig.version.length > 0) {
			return tauriConfig.version;
		}
	}

	const cargoTomlPath = path.resolve(__dirname, 'tauri', 'src-tauri', 'Cargo.toml');

	if (fs.existsSync(cargoTomlPath)) {
		const cargoToml = fs.readFileSync(cargoTomlPath, 'utf8');
		const versionMatch = cargoToml.match(/^version = "([^"]+)"/m);

		if (versionMatch) {
			return versionMatch[1];
		}
	}

	return undefined;
};

module.exports = (env, argv) => {
	const isSteamBuild = env.isSteam === 'true' || env.isSteam === true;
	const appVersion = env.appVersion || (isSteamBuild ? getTauriAppVersion() : undefined) || 'dev';
	const isShowbaseBuild = env.showbase === 'true' || env.showbase === true;

	return {
		entry: isShowbaseBuild ? {
			main: './src/Index.tsx',
		} : env.type === 'library-table' ? {
			main: './src/LibraryTable.tsx',
		} : env.type === 'library-player' ? {
			main: './src/LibraryPlayer.tsx',
		} : env.type === 'library-quest' ? {
			main: './src/LibraryQuestion.tsx',
		} : {
			config: './assets/config.js',
			main: './src/Index.tsx',
		},
		devtool: argv.mode === 'development' ? 'inline-source-map' : undefined,
		devServer: {
			static: './wwwroot',
			historyApiFallback: true,
			open: argv.mode === 'development'
		},
		experiments: isShowbaseBuild ? { css: true } : undefined,
		module: {
			rules: isShowbaseBuild ? [
				{ test: /\.tsx?$/, use: 'ts-loader' },
				// emoji-picker-react's stylesheet goes into the .css file instead of an inline <style>
				{ test: /[\\/]emoji-picker-react[\\/]dist[\\/]emoji-picker-react\.esm\.js$/, use: [emojiPickerLoader('no-style-tag')] },
				{ test: /[\\/]src[\\/]showbase[\\/]emoji-picker\.css$/, type: 'css', use: ['postcss-loader', emojiPickerLoader('css')] },
				{ test: /\.css$/, exclude: /[\\/]src[\\/]showbase[\\/]emoji-picker\.css$/, type: 'css', use: ['postcss-loader'] },
				{ test: /\.scss$/, type: 'css', use: ['sass-loader'] },
				{ test: /\.(png|jpg|jpeg|gif)$/i, type: 'asset/resource' },
				{
					test: /\.svg$/,
					oneOf: [
						// url() in stylesheets (the Clefs font): a file
						{ issuer: /\.s?css$/, type: 'asset/resource' },
						{ use: ['@svgr/webpack', 'url-loader'] }
					]
				},
				{ test: /\.(eot|ttf|woff2?|otf)$/, type: 'asset/resource' },
				{ test: /\.mp3?$/, type: 'asset/resource' },
			] : [
				{ test: /\.tsx?$/, use: 'ts-loader' },
				{ test: /\.css$/, use: argv.mode === 'development' ? ['style-loader', 'css-loader'] : ['style-loader', 'css-loader', 'postcss-loader'] },
				{
					test: /\.scss$/,
					use: [
						'style-loader',
						{
							loader: 'css-loader',
							options: { sourceMap: argv.mode === 'development' },
						},
						{
							loader: 'sass-loader',
							options: { sourceMap: argv.mode === 'development' },
						}
					]
				},
				{ test: /\.(png|jpg|jpeg|gif)$/i, type: 'asset/resource' },
				{
					test: /\.svg$/,
					use: ['@svgr/webpack', 'url-loader']
				},
				{
					test: /\.html$/,
					use: [
					  {
						loader: "html-loader",
						options: { minimize: true }
					  }
					]
				},
				{ test: /\.(eot|ttf|woff|otf)$/, type: 'asset/resource' },
				{ test: /\.mp3?$/, type: 'asset/resource' },
				// TODO: I cannot make it work, so all referenced images from manifest would be automatically copied to dist folder
				// {
				// 	test: require.resolve('./assets/manifest/manifest.json'),
				// 	use: [
				// 		{
				// 			loader: 'val-loader',
				// 			options: {
				// 				executableFile: path.resolve(
				// 					__dirname,
				// 					"assets",
				// 					"manifest",
				// 					"manifest-loader.js"
				// 				)
				// 			}
				// 		}
				// 	]
				// }
			]
		},
		resolve: {
			extensions: ['.tsx', '.ts', '.js'],
			alias: isShowbaseBuild ? showbaseAliases : {},
		},
		output: {
			filename: (pathData) => {
				return pathData.chunk.name === 'config' || argv.mode === 'development' || env.type && env.type.startsWith('library') ? '[name].js': '[name].[contenthash].js';
			},
			chunkFilename: '[name].[contenthash].js',
			cssFilename: '[name].[contenthash].css',
			cssChunkFilename: '[name].[contenthash].css',
			path: path.resolve(__dirname, 'dist'),
			publicPath: '',
			crossOriginLoading: 'anonymous',
			library: env.type && env.type.startsWith('library') ? 'sigame' : undefined,
			libraryTarget: env.type && env.type.startsWith('library') ? 'var' : undefined
		},
		optimization: {
			splitChunks: {
				chunks: 'all',
				cacheGroups: {
					commons: {
						test: /[\\/]node_modules[\\/]/,
						name: 'vendor',
						chunks: 'all'
					}
				}
			}
		},
		plugins: [
			new webpack.DefinePlugin({
				'IS_STEAM_BUILD': JSON.stringify(isSteamBuild),
				'APP_VERSION': JSON.stringify(appVersion)
			}),
			new CleanWebpackPlugin(),
			isShowbaseBuild
				? new HtmlWebPackPlugin({
					// The template loads sigame-session.js (module) and config.js (defer); the bundle scripts
					// (defer) and stylesheets are appended to <head> after them, so all scripts run in that order
					template: './src/showbase/index-template.ejs', // .ejs: not processed by html-loader, so script paths stay as written
					filename: './index.html',
					favicon: './assets/images/favicon.ico',
					inject: 'head',
					scriptLoading: 'defer',
				})
				: new HtmlWebPackPlugin({
					template: "./src/index-template.html",
					filename: "./index.html",
					favicon: './assets/images/favicon.ico'
				})].concat(
				isShowbaseBuild
					? [new EmitRawFilePlugin(path.resolve(__dirname, 'assets', 'showbase', 'config.js'), 'config.js')]
					: []
			).concat(
				argv.mode === 'production' && !isShowbaseBuild && (!env.type || !env.type.startsWith('library'))
					?  [new WorkboxPlugin.GenerateSW({
							// these options encourage the ServiceWorkers to get in there fast
							// and not allow any straggling "old" SWs to hang around
							clientsClaim: true,
							skipWaiting: true,
							maximumFileSizeToCacheInBytes: 6291456
					})]
					: []
			)
	}
};
