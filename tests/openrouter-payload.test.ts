import assert from "node:assert/strict";
import test from "node:test";
import { completionChoiceFrom } from "../src/lib/openrouter-payload";

test("OpenRouter応答から空本文とtoken上限の終了理由を取得する", () => {
  const choice = completionChoiceFrom({
    choices: [{
      message: { content: "", annotations: [{ type: "url_citation" }] },
      finish_reason: "length",
      native_finish_reason: "length",
    }],
  });
  assert.equal(choice.content, "");
  assert.equal(choice.finishReason, "length");
  assert.equal(choice.nativeFinishReason, "length");
  assert.deepEqual(choice.annotations, [{ type: "url_citation" }]);
});

test("通常本文を前後空白なしで取得する", () => {
  const choice = completionChoiceFrom({ choices: [{ message: { content: "  結論です。\n" }, finish_reason: "stop" }] });
  assert.equal(choice.content, "結論です。");
  assert.equal(choice.finishReason, "stop");
  assert.equal(choice.nativeFinishReason, null);
});
