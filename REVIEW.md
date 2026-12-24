# Review Guidance

Rules for reviewing a diff in this repo. Each one covers a mistake that reviewers have already caught
in more than one PR.

1. **Escape where the origin of a character is still known.** Flag a pass over finished output (a
   rendered table cell, a masked span) that has to guess whether a character came from the page or
   from our own serializer. The fix belongs in the layer that still holds that distinction. When text
   moves from inside markup to standalone prose, check that it is also escaped for its new position,
   such as a line start. Seen in #82, #83 and #142.
2. **A fix that adds characters to output must never render worse than before.** Look for neighbours
   that break the addition: letters, runs of the same character, code spans, text edges, another
   token. Where the addition is not provably safe, the code must fall back to the old output, and a
   test must pin that fallback. Treat any case that renders worse than `main` as a regression. Seen
   in #142 and #147.
3. **Code that now runs on more inputs needs evidence for those inputs.** When a diff loosens a guard
   or selector, name the inputs that newly reach the code and check that something was measured on
   them, not only on the case that motivated the change. Apply this to new failure paths too: one
   stray element must not abort a working export. Seen in #51 and #52.
