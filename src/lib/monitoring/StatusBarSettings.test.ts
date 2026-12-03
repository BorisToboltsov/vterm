import { render, screen } from "@testing-library/svelte";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, it } from "vitest";
import StatusBarSettings from "./StatusBarSettings.svelte";
import { resetSettings, settings } from "../settings/settings.svelte";

beforeEach(resetSettings);

it("uses the existing expanded preference with the inverse compact label", async () => {
  settings.statusBarExpanded = false;
  const { unmount } = render(StatusBarSettings);
  expect(screen.getByRole("checkbox", { name: "Compact status bar" })).toBeChecked();
  await userEvent.click(screen.getByRole("checkbox", { name: "Compact status bar" }));
  expect(settings.statusBarExpanded).toBe(true);
  expect(settings.showStatusBar).toBe(true);
  await unmount();
  render(StatusBarSettings);
  expect(screen.getByRole("checkbox", { name: "Compact status bar" })).not.toBeChecked();
  await userEvent.click(screen.getByRole("checkbox", { name: "Compact status bar" }));
  expect(settings.statusBarExpanded).toBe(false);
});
