Made-up samples, written by `node packages/providers/scripts/make-samples.ts`. No train or time in them is real.
They have the form of the feeds of the MTA (`nyct-*.pb`) and PATH (`ridepath.json`) as seen in December 2026: the same fields, codes and odd cases.
- `nyct-main-old.pb`, `nyct-main-after.pb`: the numbered lines 8 seconds apart. The first has a current header but only 3 and 4 trains that finished
  8 hours before, as the MTA sometimes serves.
- `stop-names.json`: the public names of the last stops used.
