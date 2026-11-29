'use strict';
const webpack = require('webpack');
const path = require('node:path');
const root = path.resolve(__dirname, '../..');
const admin = path.resolve(root, '../zwanga-admin');
webpack(
  {
    mode: 'development',
    devtool: false,
    target: 'web',
    entry: path.join(__dirname, 'admin.entry.tsx'),
    output: { path: path.join(root, 'tmp/jobs-e2e'), filename: 'admin.js' },
    resolve: {
      extensions: ['.ts', '.tsx', '.js', '.mjs'],
      alias: { '@': admin },
      modules: [
        path.join(admin, 'node_modules'),
        path.join(root, 'node_modules'),
      ],
    },
    module: {
      rules: [
        {
          test: /\.tsx?$/,
          exclude: /node_modules/,
          use: path.join(__dirname, 'ts-loader.cjs'),
        },
        { test: /\.css$/, use: path.join(__dirname, 'css-loader.cjs') },
      ],
    },
    plugins: [
      new webpack.DefinePlugin({
        'process.env.NEXT_PUBLIC_API_PUBLIC_URL': JSON.stringify('/api/v1'),
      }),
    ],
  },
  (error, stats) => {
    if (error || stats.hasErrors()) {
      console.error(
        error?.message ?? stats.toString({ all: false, errors: true }),
      );
      process.exitCode = 1;
    } else
      console.log(
        'Isolated admin browser bundle built (real components and API client).',
      );
  },
);
