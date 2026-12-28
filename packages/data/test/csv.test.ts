import assert from "node:assert/strict";
import { test } from "node:test";
import { csvRecords, csvRows } from "../src/csv.ts";
import { titleCase } from "../src/names.ts";
import { fixture } from "./helpers.ts";

test("quoted commas, doubled quotes, newlines, BOM and CRLF", () => {
  assert.deepEqual([...csvRows('\uFEFFa,b,c\r\n"1,5","say ""hi""",\r\n"two\nlines",x,y')], [
    ["a", "b", "c"], ["1,5", 'say "hi"', ""], ["two\nlines", "x", "y"],
  ]);
});

test("routes.txt descriptions containing commas stay in one field", () => {
  const rows = [...csvRecords(fixture("sub")["routes.txt"], ["route_id", "route_desc", "route_color"])];
  const one = rows.find((r) => r.route_id === "1")!;
  assert.match(one.route_desc, /,/);
  assert.match(one.route_color, /^[0-9A-F]{6}$/i);
});

test("fails on a missing column or an unterminated quote", () => {
  assert.throws(() => [...csvRecords("a,b\n1,2\n", ["c"])], /missing column "c"/);
  assert.throws(() => [...csvRows('a\n"open')], /quoted field/);
});

test("station names are title-cased", () => {
  assert.equal(titleCase("NEW YORK PENN STATION"), "New York Penn Station");
  assert.equal(titleCase("MIDDLETOWN NY"), "Middletown NY");
  assert.equal(titleCase("30TH ST. PHL."), "30th St. Phl.");
  assert.equal(titleCase("WOOD-RIDGE"), "Wood-Ridge");
  assert.equal(titleCase("WAYNE/ROUTE 23 TRANSIT CENTER [RR]"), "Wayne/Route 23 Transit Center");
  assert.equal(titleCase("VALLEY -SEC"), "Valley - Sec");
});
