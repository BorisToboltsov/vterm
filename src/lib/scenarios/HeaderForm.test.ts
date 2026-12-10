import { cleanup, fireEvent, render, screen, within } from "@testing-library/svelte";
import { afterEach, describe, expect, it, vi } from "vitest";

// The description form (ADR 0092): the fields of the `# vterm:` header with
// what each answers for, and the parameters as rows — a variable that is no
// variable, a reserved one, a doubled one, a label left empty, a choice with
// nothing to choose; «Save» stays off until the form reads back.

import HeaderForm, { metaOfRows, optionsOf, rowProblem } from "./HeaderForm.svelte";
import type { RecipeMeta } from "./recipe";

afterEach(cleanup);

const META: RecipeMeta = {
  name: "Backup",
  description: "Dumps it",
  os: ["debian", "ubuntu"],
  sudo: true,
  check: true,
  params: [
    { name: "DB_NAME", label: "Database", type: "text", options: [], default: "app", required: true, hint: "" },
    { name: "WHERE", label: "Where", type: "choice", options: ["stage", "prod"], default: "stage", required: false, hint: "" },
  ],
};

describe("HeaderForm", () => {
  it("starts from the meta it was given", async () => {
    render(HeaderForm, { props: { initial: META, onsave: () => {} } });
    const form = await screen.findByTestId("header-form");
    expect(form.querySelector<HTMLInputElement>("#hf-name")!.value).toBe("Backup");
    expect(form.querySelector<HTMLInputElement>("#hf-os")!.value).toBe("debian, ubuntu");
    expect(form.querySelector<HTMLInputElement>("#hf-sudo")!.checked).toBe(true);
    expect(within(form).getAllByLabelText("Variable").map((i) => (i as HTMLInputElement).value)).toEqual(["DB_NAME", "WHERE"]);
    expect(within(form).getAllByLabelText("Options").map((i) => (i as HTMLInputElement).value)).toEqual(["", "stage, prod"]);
  });

  it("refuses a bad variable, a reserved one, a doubled one, a missing label and a choice with one option — and keeps «Save» off", async () => {
    const onsave = vi.fn();
    render(HeaderForm, { props: { initial: { ...META, params: [] }, onsave } });
    const form = await screen.findByTestId("header-form");
    // The name alone can hold the save off; with no parameters, nothing else does.
    expect(within(form).getByTestId("header-save")).not.toBeDisabled();
    await fireEvent.input(form.querySelector<HTMLInputElement>("#hf-name")!, { target: { value: " " } });
    expect(within(form).getByTestId("header-save")).toBeDisabled();
    expect(within(form).queryByRole("alert")).toBeNull();
    await fireEvent.input(form.querySelector<HTMLInputElement>("#hf-name")!, { target: { value: "Backup" } });
    expect(within(form).getByTestId("header-save")).not.toBeDisabled();
    // A row appears with its own key; its empty variable is refused.
    await fireEvent.click(within(form).getByTestId("params-add"));
    expect(within(form).getByRole("alert")).toHaveTextContent(/capital letters/i);
    expect(within(form).getByTestId("header-save")).toBeDisabled();
    const vars = () => within(form).getAllByLabelText("Variable");
    const labels = () => within(form).getAllByLabelText("Label");
    await fireEvent.input(labels()[0], { target: { value: "Database" } });
    await fireEvent.input(vars()[0], { target: { value: "PATH" } });
    expect(within(form).getByRole("alert")).toHaveTextContent(/shell's own/i);
    await fireEvent.input(vars()[0], { target: { value: "DB_NAME" } });
    expect(within(form).queryByRole("alert")).toBeNull();
    await fireEvent.click(within(form).getByTestId("params-add"));
    await fireEvent.input(vars()[1], { target: { value: "DB_NAME" } });
    expect(within(form).getByRole("alert")).toHaveTextContent(/already taken/i);
    await fireEvent.input(vars()[1], { target: { value: "TOKEN" } });
    expect(within(form).getByRole("alert")).toHaveTextContent(/needs a label/i);
    await fireEvent.input(labels()[1], { target: { value: "Token" } });
    expect(within(form).queryByRole("alert")).toBeNull();
    // A choice with one option is no choice.
    await fireEvent.change(within(form).getAllByLabelText("Type")[1], { target: { value: "choice" } });
    await fireEvent.input(within(form).getAllByLabelText("Options")[1], { target: { value: "stage" } });
    expect(within(form).getByRole("alert")).toHaveTextContent(/two options/i);
    expect(within(form).getByTestId("header-save")).toBeDisabled();
    await fireEvent.click(within(form).getByTestId("header-save"));
    expect(onsave).not.toHaveBeenCalled();
    await fireEvent.input(within(form).getAllByLabelText("Options")[1], { target: { value: "stage, prod" } });
    expect(within(form).queryByRole("alert")).toBeNull();
    expect(within(form).getByTestId("header-save")).not.toBeDisabled();
    // A secret carries no default: the field is off.
    await fireEvent.change(within(form).getAllByLabelText("Type")[0], { target: { value: "secret" } });
    expect(within(form).getAllByLabelText("Default")[0]).toBeDisabled();
    await fireEvent.click(within(form).getByTestId("header-save"));
    expect(onsave).toHaveBeenCalledTimes(1);
    expect(onsave.mock.calls[0][0].params[0]).toMatchObject({ name: "DB_NAME", type: "secret", default: "" });
  });

  it("hands back the meta the rows hold", () => {
    expect(
      metaOfRows(" Backup ", "One phrase", " Debian, Ubuntu, debian ", true, false, [
        { id: "1", name: "DB_NAME", label: " Database ", type: "text", options: "", def: "app", required: true, hint: " hint " },
        { id: "2", name: "WHERE", label: "Where", type: "choice", options: " stage, prod , ", def: "nope", required: false, hint: "" },
        { id: "3", name: "TOKEN", label: "Token", type: "secret", options: "", def: "leaked", required: false, hint: "" },
        { id: "4", name: "FLAG", label: "Flag", type: "bool", options: "", def: "whatever", required: false, hint: "" },
      ]),
    ).toEqual({
      name: "Backup",
      description: "One phrase",
      os: ["debian", "ubuntu"],
      sudo: true,
      check: false,
      params: [
        { name: "DB_NAME", label: "Database", type: "text", options: [], default: "app", required: true, hint: "hint" },
        // A default the options do not offer is dropped, as the parser would.
        { name: "WHERE", label: "Where", type: "choice", options: ["stage", "prod"], default: "", required: false, hint: "" },
        { name: "TOKEN", label: "Token", type: "secret", options: [], default: "", required: false, hint: "" },
        { name: "FLAG", label: "Flag", type: "bool", options: [], default: "false", required: false, hint: "" },
      ],
    });
    expect(optionsOf({ id: "x", name: "A", label: "A", type: "choice", options: " a , , b ", def: "", required: false, hint: "" })).toEqual(["a", "b"]);
    expect(rowProblem([{ id: "1", name: "A", label: "A", type: "choice", options: "", def: "", required: false, hint: "" }])).toBe("options");
  });
});
