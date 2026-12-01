globalThis.__tscacheFetcherSelf = import.meta.url;

export default {
  async fetch() {
    return { timestamps: [], fields: {} };
  },
};
