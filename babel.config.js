module.exports = function (api) {
  api.cache(true);
  return {
    presets: ["babel-preset-expo"],
    plugins: [
      // Inlines drizzle/*.sql as string literals at build time. Metro's JS
      // transformer would otherwise try to parse the raw SQL as JavaScript.
      ["inline-import", { extensions: [".sql"] }],
    ],
  };
};
