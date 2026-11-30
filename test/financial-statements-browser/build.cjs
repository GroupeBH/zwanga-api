'use strict';
const webpack = require('webpack'),
  path = require('node:path');
const root = path.resolve(__dirname, '../..'),
  admin = path.resolve(root, '../zwanga-admin');
webpack(
  {
    mode: 'development',
    devtool: false,
    target: 'web',
    entry: path.join(__dirname, 'entry.tsx'),
    output: {
      path: path.join(root, 'tmp/financial-statements-browser'),
      filename: 'admin.js',
    },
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
          use: path.join(root, 'test/jobs-e2e/ts-loader.cjs'),
        },
        {
          test: /\.css$/,
          use: path.join(root, 'test/jobs-e2e/css-loader.cjs'),
        },
      ],
    },
    // Next normally replaces these at build time; this isolated host has no Next server.
    plugins: [
      new webpack.DefinePlugin({
        'process.env': JSON.stringify({
          NODE_ENV: 'development',
          NEXT_PUBLIC_API_PUBLIC_URL: '/',
        }),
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
        'Real financial admin workspace bundled for loopback-only tests.',
      );
  },
);
