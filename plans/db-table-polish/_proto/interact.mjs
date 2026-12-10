// The prototype's interactions, driven in headless Chrome: the date picker of a
// temporal cell, the commit and the cancel. Prints what held and what did not.
import { open, sleep } from "./cdp.mjs";

const B = "http://localhost:5199/render-db-table";
const ctx = await open(`${B}?v=doc&icons=new&hl=derived&marker=corner&apply=toolbar&extra=1&picker=1`);
const results = [];
const check = (name, ok, detail = "") => {
  results.push(ok ? `  ok    ${name}` : `  FAIL  ${name}${detail ? ` — ${detail}` : ""}`);
};

const q = (sel) => `document.querySelector(${JSON.stringify(sel)})`;
const inputValue = () => ctx.evaluate(`${q("[data-cell-input]")}?.value ?? null`);
const picker = () => ctx.evaluate(`!!${q('[role="dialog"]')}`);
const month = () => ctx.evaluate(`document.querySelector('[role="dialog"] span.flex-1')?.textContent ?? null`);
const selectedDay = () => ctx.evaluate(`${q('[role="dialog"] [aria-selected="true"]')}?.textContent ?? null`);
const cell = (r, c) => ctx.evaluate(`${q(`[data-cell="${r}:${c}"]`)}?.textContent.trim() ?? null`);
const painted = (r, c) => ctx.evaluate(`!!${q(`[data-cell="${r}:${c}"]`)}?.style.backgroundColor`);
const edits = () => ctx.evaluate(`window.__edits ?? []`);
const count = () => ctx.evaluate(`${q('[data-testid="db-table-edits-count"]')}?.textContent.trim() ?? null`);
const focusedIsInput = () => ctx.evaluate(`document.activeElement?.hasAttribute("data-cell-input") ?? false`);

try {
  await sleep(2500);
  const ORIG = "2026-12-10 09:14:03.512+03";
  check("the cell shows the database's text", (await cell(0, 5)) === ORIG, await cell(0, 5));

  // 1. A double-click opens the editor and, on a temporal cell, the picker.
  await ctx.dblclick('[data-cell="0:5"]');
  await sleep(500);
  check("1. double-click: the input holds the value", (await inputValue()) === ORIG, await inputValue());
  check("1. double-click: the picker is open", await picker());
  check("1. the input is focused", await focusedIsInput());
  check(
    "1. the text is selected for typing over",
    await ctx.evaluate(`${q("[data-cell-input]")}.selectionStart === 0 && ${q("[data-cell-input]")}.selectionEnd === ${q("[data-cell-input]")}.value.length`),
  );

  // 2. A day: the text keeps its clock and the zone offset.
  check("2. day 18 is in the calendar", await ctx.clickText('[role="dialog"] [role="gridcell"]', "18"));
  await sleep(200);
  check("2. a day keeps the clock and the offset", (await inputValue()) === "2026-12-18 09:14:03.512+03", await inputValue());
  check("2. the day is marked chosen", (await selectedDay()) === "18", await selectedDay());
  check("2. a click in the picker does not close the editor", await picker() && (await inputValue()) !== null);

  // 3. Typed over: the calendar follows the text.
  await ctx.evaluate(`${q("[data-cell-input]")}.setSelectionRange(0, ${q("[data-cell-input]")}.value.length)`);
  await ctx.type("2027-01-05 10:00:00+03");
  await sleep(300);
  check("3. the text typed is the cell's", (await inputValue()) === "2027-01-05 10:00:00+03", await inputValue());
  check("3. the calendar follows the text", (await month()) === "Январь 2027" && (await selectedDay()) === "5", `${await month()} / ${await selectedDay()}`);

  // 4. «Now»: this computer's clock, in the zone offset the cell had.
  await ctx.clickText('[role="dialog"] button', "Сейчас");
  await sleep(200);
  check("4. «Now» writes the clock of this computer, the offset kept", /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\+03$/.test((await inputValue()) ?? ""), await inputValue());

  // 5. The stepper.
  const before = (await inputValue()).split(":")[1];
  await ctx.click('[aria-label="Минута вперёд"]');
  await sleep(200);
  const after = (await inputValue()).split(":")[1];
  check("5. the stepper moves the minute", Number(after) === (Number(before) + 1) % 60, `${before} → ${after}`);

  // 6. Escape twice: the picker, then the edit.
  await ctx.press("Escape");
  await sleep(200);
  check("6. Escape closes the picker, the edit stays", !(await picker()) && (await inputValue()) !== null);
  await ctx.press("Escape");
  await sleep(200);
  check("6. Escape again drops the edit", (await inputValue()) === null && (await cell(0, 5)) === ORIG, await cell(0, 5));
  check("6. nothing was recorded", (await edits()).length === 0, JSON.stringify(await edits()));

  // 7. A day and Enter: the change is in.
  await ctx.dblclick('[data-cell="1:5"]');
  await sleep(500);
  await ctx.clickText('[role="dialog"] [role="gridcell"]', "25");
  await sleep(200);
  await ctx.press("Enter");
  await sleep(300);
  const last = (await edits()).at(-1);
  check("7. Enter commits the picked day", JSON.stringify(last) === JSON.stringify(["set", 1, 5, "2026-12-25 08:02:11.09+03"]), JSON.stringify(last));
  check("7. the cell shows it and is painted as edited", (await cell(1, 5)) === "2026-12-25 08:02:11.09+03" && (await painted(1, 5)), await cell(1, 5));
  check("7. the toolbar counts it", (await count()) === "Изменений: 5", await count());

  // 8. The calendar button opens and closes the picker; a click elsewhere commits.
  await ctx.dblclick('[data-cell="1:5"]');
  await sleep(500);
  check("8. the edit opens with the picker", await picker());
  await ctx.click('[aria-label="Дата и время"]');
  await sleep(200);
  check("8. the button closes the picker", !(await picker()) && (await inputValue()) !== null);
  await ctx.click('[aria-label="Дата и время"]');
  await sleep(200);
  check("8. and opens it again", await picker());
  await ctx.click('[data-cell="1:2"]');
  await sleep(300);
  check("8. a click elsewhere closes the picker and the edit", !(await picker()) && (await inputValue()) === null);
  check("8. an untouched edit records nothing", (await edits()).length === 1, String((await edits()).length));

  // 9. NULL from the picker.
  await ctx.dblclick('[data-cell="2:6"]');
  await sleep(500);
  await ctx.clickText('[role="dialog"] button', "NULL");
  await sleep(300);
  check("9. NULL is recorded", JSON.stringify((await edits()).at(-1)) === JSON.stringify(["set", 2, 6, null]), JSON.stringify((await edits()).at(-1)));
  check("9. the cell shows NULL and the edit closed", (await cell(2, 6)) === "NULL" && (await inputValue()) === null, await cell(2, 6));

  // 10. A date without a clock: no time row.
  await ctx.dblclick('[data-cell="0:7"]');
  await sleep(500);
  check("10. a DATE cell opens the picker without the clock", (await picker()) && !(await ctx.evaluate(`!!${q('[aria-label="Часы"]')}`)));
  await ctx.clickText('[role="dialog"] [role="gridcell"]', "18");
  await sleep(200);
  check("10. a day is the whole value", (await inputValue()) === "2026-12-18", await inputValue());
  check("10. the footer says «Today»", await ctx.evaluate(`[...document.querySelectorAll('[role="dialog"] button')].some((b) => b.textContent.trim() === "Сегодня")`));
  await ctx.press("Escape");
  await ctx.press("Escape");
  await sleep(200);

  // 11. Setting back what it was is no change (dbedit.setCell).
  await ctx.dblclick('[data-cell="1:5"]');
  await sleep(500);
  await ctx.evaluate(`${q("[data-cell-input]")}.setSelectionRange(0, 99)`);
  await ctx.type("2026-12-10 08:02:11.09+03");
  await ctx.press("Enter");
  await sleep(300);
  check("11. typed back to the original: no longer edited", !(await painted(1, 5)) && (await count()) === "Изменений: 4", `${await painted(1, 5)} / ${await count()}`);
} catch (e) {
  results.push(`  DRIVER ${e.message}`);
}

console.log(results.join("\n"));
console.log(ctx.said.length ? `the page said:\n${ctx.said.join("\n")}` : "the page said nothing");
await ctx.close();
