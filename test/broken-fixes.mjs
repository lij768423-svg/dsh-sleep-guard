// For the tests of what happens when making suggestions fails.

/** Three shells deep, with escaped quotes. Runs 6 seconds. */
export const NESTED = `bash -c "bash -c \\"echo \\\\\\"a b\\\\\\"; sleep 6\\"; true"`;

/** Makes fixes() throw until the test ends: no other function uses this expression. */
export function breakFixes(t) {
  const native = RegExp.prototype.test;
  RegExp.prototype.test = function (text) {
    if (this.source === String.raw`\|\s*tail\b`) throw new Error("broken on purpose");
    return native.call(this, text);
  };
  t.after(() => { RegExp.prototype.test = native; });
}
