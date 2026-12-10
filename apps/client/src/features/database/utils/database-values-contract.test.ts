import { describe, expect, it } from "vitest";
import {
  databaseFileIds,
  databaseUserIds,
  normalizeDatabaseValue,
  normalizeDatabaseCheckboxValue,
  remapDatabaseAttachmentReferences,
} from "../../../../../../packages/api-contract/src/database-values";

describe("database identity and attachment contracts", () => {
  const id = "abcdef01-2345-4234-8234-123456789abc";
  const target = "abcdef02-2345-4234-8234-123456789abc";
  it("canonicalizes identities and rejects duplicate file identities regardless of case", () => {
    expect(databaseUserIds([{ id }, { id: id.toUpperCase() }])).toEqual([id]);
    expect(normalizeDatabaseValue("user", { id: id.toUpperCase() })).toEqual({
      id,
    });
    expect(normalizeDatabaseValue("page_reference", id.toUpperCase())).toBe(id);
    expect(
      normalizeDatabaseValue("file", [{ attachmentId: id.toUpperCase() }]),
    ).toEqual([{ attachmentId: id }]);
    expect(() =>
      normalizeDatabaseValue("file", [
        { attachmentId: id },
        { attachmentId: id.toUpperCase() },
      ]),
    ).toThrow();
  });
  it("remaps legacy uppercase file identities through canonical attachment mappings", () => {
    const value = [{ attachmentId: id.toUpperCase() }];
    expect(databaseFileIds(value)).toEqual([id]);
    expect(
      remapDatabaseAttachmentReferences(value, new Map([[id, target]])),
    ).toEqual([{ attachmentId: target }]);
    expect(() => remapDatabaseAttachmentReferences(value, new Map())).toThrow(
      "mapping",
    );
    expect(remapDatabaseAttachmentReferences(value, new Map(), true)).toEqual(
      [],
    );
  });
});

describe("stored checkbox compatibility", () => {
  const no = "\u043d\u0435\u0442";
  it.each([
    [false, false],
    [no, false],
    [JSON.stringify(no), false],
    [JSON.stringify(JSON.stringify(no)), false],
    [{ value: no, rawValueBeforeTypeChange: "old" }, false],
    [null, false],
    ["", false],
    [" ", false],
    ["unrecognized", true],
    ["\u0434\u0430", true],
    [true, true],
  ])("reads %j as %s", (value, expected) => {
    expect(normalizeDatabaseCheckboxValue(value)).toBe(expected);
  });

  it("preserves strict validation on new writes", () => {
    expect(normalizeDatabaseValue("checkbox", no)).toBe(false);
    expect(normalizeDatabaseValue("checkbox", "")).toBeNull();
    for (const value of ["unrecognized", JSON.stringify(no), " "]) {
      expect(() => normalizeDatabaseValue("checkbox", value)).toThrow(
        "Invalid checkbox",
      );
    }
  });
});
