// Serves the patched text of a swagger-client file in place of its installed
// source, keeping the file's own path so its imports resolve as installed.
// See swagger-client-patches/BUILDING.md.
module.exports = function swaggerClientPatchLoader(source) {
  const { files } = this.getOptions();
  return files[this.resourcePath] ?? source;
};
