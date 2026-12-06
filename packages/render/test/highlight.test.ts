import assert from "node:assert/strict";
import test from "node:test";
import {
  DEFAULT_PHRASE_MAX_CHARS,
  buildPhraseGroups,
  highlightedIndices,
  inGroup,
  phraseGroupAt,
} from "../src/text/highlight";

function chars(text: string): Array<{ t: string }> {
  return Array.from(text).map((t) => ({ t }));
}

test("phrase 分组：覆盖全部字、不重叠、不超过上限", () => {
  const words = chars("为什么天空是蓝的？不是因为反射海洋。");
  const groups = buildPhraseGroups(words);
  assert.equal(groups[0]!.first, 0);
  assert.equal(groups[groups.length - 1]!.last, words.length - 1);

  let cursor = 0;
  for (const group of groups) {
    assert.equal(group.first, cursor);
    assert.ok(group.last >= group.first);
    // 标点会贴到上一组，允许比上限多 1 个字。
    assert.ok(group.last - group.first + 1 <= DEFAULT_PHRASE_MAX_CHARS + 1);
    cursor = group.last + 1;
  }
  assert.equal(cursor, words.length);
});

test("phrase 分组：标点优先，末尾孤字从上一组借字", () => {
  const punctuation = buildPhraseGroups(chars("好。我明白了"));
  assert.deepEqual(punctuation, [
    { first: 0, last: 1 },
    { first: 2, last: 5 },
  ]);

  const afterFullGroup = buildPhraseGroups(chars("一二三四。五"));
  assert.deepEqual(afterFullGroup, [
    { first: 0, last: 4 },
    { first: 5, last: 5 },
  ]);

  const five = buildPhraseGroups(chars("一二三四五"));
  assert.deepEqual(five, [
    { first: 0, last: 2 },
    { first: 3, last: 4 },
  ]);
});

test("phrase 分组：空输入与单字", () => {
  assert.deepEqual(buildPhraseGroups([]), []);
  assert.deepEqual(buildPhraseGroups(chars("天")), [{ first: 0, last: 0 }]);
});

test("phrase 查询与高亮集合", () => {
  const words = chars("普通人如何成为天才");
  const groups = buildPhraseGroups(words);
  const active = 3;
  const group = phraseGroupAt(groups, active);
  assert.ok(group);
  assert.equal(inGroup(group, 0), true);
  assert.equal(inGroup(group, 8), false);

  assert.deepEqual(highlightedIndices("char", words.length, active, groups), [3]);
  assert.deepEqual(
    highlightedIndices("phrase", words.length, active, groups),
    [0, 1, 2, 3],
  );
  assert.deepEqual(highlightedIndices("none", words.length, active, groups), []);
  assert.equal(highlightedIndices("line", words.length, active, groups).length, words.length);
});
