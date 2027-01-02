import { expect, test, type Page } from "@playwright/test";

import {
  busan, commute, direct, journey, longNames, mockApi, type MockApi, onItsWay, riding, saved, serve, uncovered, waitingAtLeg,
} from "./fixtures";

let api: MockApi;
let pageErrors: string[];
let consoleErrors: string[];

async function open(page: Page, change: Partial<MockApi> = {}) {
  api = mockApi(change);
  await serve(page, api);
  await page.goto("/");
}

test.beforeEach(({ page }) => {
  pageErrors = [];
  consoleErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  page.on("console", (message) => message.type() === "error" && consoleErrors.push(message.text()));
});
test.afterEach(() => {
  expect(pageErrors, "page errors").toEqual([]);
  expect(api.outside, "requests to other sites").toEqual([]);
});

const button = (page: Page, name: string | RegExp) => page.getByRole("button", { name, exact: true });
const region = (page: Page, name: string) => page.getByRole("region", { name });
const calls = () => api.sent.map(({ call }) => call);

/** Nothing scrolls sideways, and every button is big enough to tap. */
async function expectTidy(page: Page) {
  const { overflow, small } = await page.evaluate(() => ({
    overflow: document.documentElement.scrollWidth - window.innerWidth,
    small: [...document.querySelectorAll<HTMLElement>("main button, main .segments label")]
      .filter((element) => element.checkVisibility())
      .map((element) => ({ name: element.ariaLabel ?? element.innerText, box: element.getBoundingClientRect() }))
      .filter(({ box }) => Math.min(box.width, box.height) < 43.99)
      .map(({ name, box }) => `${name}: ${box.width}x${box.height}`),
  }));
  expect(overflow).toBeLessThanOrEqual(0);
  expect(small).toEqual([]);
}

async function rideSavedRoute(page: Page) {
  await expectTidy(page);
  await button(page, /^출근/).click();
  await expect(page.getByTestId("chosen-train")).toHaveText("오이도행곧 도착");
  await expectTidy(page);

  await button(page, "상계").click();
  await expect(page.getByRole("listitem").filter({ hasText: /^상계$/ })).toBeInViewport();
  await expectTidy(page);
  await region(page, "열차 고르기").getByRole("button", { name: "사당행, 2정거장 전" }).click();
  await expect(page.getByRole("listitem")).toHaveCount(0);
  await expect(page.getByTestId("chosen-train")).toHaveText("사당행2정거장 전");
  await button(page, "이 열차 타기").click();

  await expect(page.getByTestId("ride-goal")).toContainText("동대문역사문화공원에서 내리기");
  await expectTidy(page);
  await button(page, "노원").click();
  await expect(page.getByRole("listitem")).toHaveCount(13);
  await expectTidy(page);
  await button(page, "노원").click();
  await expect(page.getByRole("listitem")).toHaveCount(0);
  await button(page, "내렸어요").click();

  await expect(page.getByRole("heading", { name: "동대문역사문화공원 도착" })).toBeVisible();
  await expectTidy(page);
  await button(page, "타임라인에 합치기").click();
  await expect(page.getByText("타임라인에 합쳤어요")).toBeVisible();
  await button(page, "완료").click();
  await expect(region(page, "저장한 경로")).toBeVisible();

  expect(calls()).toEqual([
    "POST /journeys", "POST /journeys/current/board", "POST /journeys/current/alight",
    "POST /journeys/current/commit-timeline", "POST /journeys/current/dismiss",
  ]);
  expect(api.sent[1].body).toEqual({ train_no: "4102", retroactive: false });
}

test("a saved route from the first tap to 완료", async ({ page }) => {
  await open(page);
  await expect(page.locator(".map-stage canvas")).toBeVisible();
  await rideSavedRoute(page);
  await expect(page.locator(".map-stage[data-failed]")).toHaveCount(0);
  expect(consoleErrors).toEqual([]);
});

test("choosing a train on the map", async ({ page }) => {
  await open(page, { current: journey(direct, "awaiting_board") });
  await page.locator(".map-train", { hasText: "사당행" }).first().click();
  await expect(page.getByTestId("chosen-train")).toContainText("사당행");
});

test("the station pulses until the boarded train pulls in", async ({ page }) => {
  await open(page, { current: journey(direct, "awaiting_board") });
  const pulse = page.locator(".map-pulse");
  const wayBack = button(page, "내 열차로 돌아가기");
  await expect(pulse).toHaveCSS("visibility", "visible");
  await button(page, "상계").click();
  const row = page.getByRole("listitem").filter({ hasText: /^상계$/ });
  expect(await row.evaluate((item) => getComputedStyle(item, "::after").animationName)).toBe("stop-pulse");

  api.current = onItsWay(2, "arrived");
  await page.reload();
  await expect(page.getByText("열차를 기다리는 중")).toBeVisible();
  await expect(pulse).toHaveCSS("visibility", "visible");
  await expect(wayBack).toHaveCount(0);
  const x = page.viewportSize()!.width - 120; // clear of the panel on a wide screen
  await page.mouse.move(x, 260);
  await page.mouse.down();
  await page.mouse.move(x + 60, 300, { steps: 4 });
  await page.mouse.up();
  await expectTidy(page);
  await wayBack.click();
  await expect(wayBack).toHaveCount(0);

  api.current = { ...onItsWay(0, "arrived"), train: { ...riding(direct, 0).train!, status: "arrived" } };
  await expect(pulse).toHaveCount(0, { timeout: 10_000 });
});

test("the station ring stays still with reduced motion", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await open(page, { current: journey(direct, "awaiting_board") });
  const pulse = page.locator(".map-pulse");
  await expect(pulse).toHaveCSS("visibility", "visible");
  expect(await pulse.evaluate((ring) => getComputedStyle(ring, "::before").animationName)).toBe("none");
});

test("the ride works when the map can't draw", async ({ page }) => {
  await page.addInitScript(() => {
    HTMLCanvasElement.prototype.getContext = () => null;
  });
  await open(page);
  await expect(page.locator(".map-stage[data-failed]")).toHaveCount(1);
  await rideSavedRoute(page);
});

test("the ride works when the map host is down", async ({ page }) => {
  await open(page, { mapStatus: 500 });
  await rideSavedRoute(page);
});

test("searching with a via station and saving the result", async ({ page }) => {
  await open(page, { saved: [] });
  await expect(page.getByText("자주 타는 경로를 저장해 두면 한 번에 시작할 수 있어요.")).toBeVisible();
  await button(page, "다른 역으로 가기").click();
  await button(page, "경유역 추가").click();
  for (const [field, text, option] of [
    ["출발역", "상계", "상계 4호선"], ["경유역 1", "왕십", "왕십리 2호선"], ["도착역", "선릉", "선릉 2호선"],
  ]) {
    await page.getByRole("combobox", { name: field }).fill(text);
    await page.getByRole("option", { name: option }).click();
  }
  await expectTidy(page);
  await button(page, "경로 찾기").click();
  await expect(button(page, /^52분 환승 2회/)).toBeVisible();
  await expectTidy(page);
  expect(api.sent[0].body).toEqual({
    start: "상계", end: "선릉", start_id: "0410", end_id: "0220", vias: [{ name: "왕십리", station_id: "0208" }],
  });

  await button(page, "52분 경로 저장").click();
  await page.getByRole("textbox", { name: "경로 이름" }).fill("출근");
  await button(page, "저장").click();
  await expect(button(page, /^출근 상계에서 선릉/)).toBeVisible();
  await expect(page.getByRole("combobox")).toHaveCount(0);
  expect(calls()).toEqual(["POST /routes", "POST /saved-routes"]);
});

test("settings are kept", async ({ page }) => {
  await open(page);
  await button(page, "설정").click();
  await expectTidy(page);
  await page.getByRole("radio", { name: "2", exact: true }).check();
  await page.getByRole("radio", { name: "어둡게" }).check();
  await expect.poll(() => api.alarm.stops_before).toBe(2);
  await page.goBack();
  await expect(page.getByRole("heading", { name: "설정" })).toHaveCount(0);
  await expect(region(page, "저장한 경로")).toBeVisible();

  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await button(page, "설정").click();
  await expect(page.getByRole("radio", { name: "2", exact: true })).toBeChecked();
  await expect(page.getByRole("radio", { name: "어둡게" })).toBeChecked();
});

test("a failed send can wait, then go out", async ({ page }) => {
  await open(page, { current: journey(commute, "push_failed") });
  await expect(page.getByText("전송 중 네트워크 오류가 발생했어요.")).toBeVisible();
  await expectTidy(page);
  await button(page, "나중에").click();
  await expect(region(page, "저장한 경로")).toBeVisible();
  await page.reload();
  await button(page, "다시 보내기").click();
  await expect(page.getByRole("heading", { name: "선릉 도착" })).toBeVisible();
  expect(calls()).toEqual(["POST /journeys/current/retry-push"]);
});

test("a line without live trains", async ({ page }) => {
  await open(page, { current: journey(uncovered, "awaiting_board") });
  await expectTidy(page);
  await button(page, "탑승").click();
  await expect(page.getByText("실시간 위치가 없어 시간표로 추정하고 있어요.")).toBeVisible();
  expect(api.sent[0].body).toEqual({ train_no: null, retroactive: false });
});

test("changing from a live line to one that runs on a timetable", async ({ page }) => {
  const note = page.getByText("시간표 기준 · 실제와 다를 수 있어요");
  await open(page, { current: waitingAtLeg(busan, 0) });
  await expect(button(page, "이 열차 타기")).toBeEnabled();
  await expect(note).toHaveCount(0);

  api.current = waitingAtLeg(busan, 1);
  await page.reload();
  await expect(note).toBeVisible();
  await expectTidy(page);
  await button(page, "더 보기").click();
  await button(page, "열차 없이 탑승").click();
  await expect(page.getByText("실시간 위치가 없어 시간표로 추정하고 있어요.")).toBeVisible();
  await expect(note).toHaveCount(0);
  expect(api.sent.map(({ body }) => body)).toEqual([{ train_no: null, retroactive: false }]);
});

test("asking before cancelling, with the keyboard", async ({ page }) => {
  await open(page, { current: riding(commute, 3) });
  await button(page, "더 보기").focus();
  await page.keyboard.press("Enter");
  await button(page, "여정 취소").click();
  await expect(page.getByRole("dialog", { name: "여정을 취소할까요?" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(button(page, "더 보기")).toBeFocused();
  expect(calls()).toEqual([]);
});

test("long station names never overlap on a phone", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page, { current: riding(longNames, 1), saved: [saved("긴 이름의 경로도 한 줄에 들어가야 해요", longNames)] });
  await expect(button(page, "동대문역사문화공원")).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  const [prev, center, next] = await page.locator(".station-sign > *").evaluateAll((names) => names.map((name) => {
    const text = document.createRange();
    text.selectNodeContents(name);
    const box = name.matches("button") ? name.getBoundingClientRect() : text.getBoundingClientRect();
    return { left: box.left, right: box.right };
  }));
  expect(prev.left).toBeGreaterThanOrEqual(0);
  expect(prev.right).toBeLessThanOrEqual(center.left);
  expect(center.right).toBeLessThanOrEqual(next.left);
  expect(next.right).toBeLessThanOrEqual(390);
  await expectTidy(page);
});

test("long line names never cover the station in route results", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 780 });
  await open(page, { saved: [], results: [busan, uncovered] });
  await button(page, "다른 역으로 가기").click();
  for (const [field, text, option] of [["출발역", "상계", "상계 4호선"], ["도착역", "선릉", "선릉 2호선"]]) {
    await page.getByRole("combobox", { name: field }).fill(text);
    await page.getByRole("option", { name: option }).click();
  }
  await button(page, "경로 찾기").click();
  await expect(button(page, /^16분 환승/)).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  const routes = await page.locator(".route-row__legs").evaluateAll((all) => all.map((legs) =>
    [...legs.children].map((row) => [...row.children].map((cell) => {
      const text = document.createRange();
      text.selectNodeContents(cell);
      const box = cell.matches(".line-badge") ? cell.getBoundingClientRect() : text.getBoundingClientRect();
      return { left: box.left, right: box.right };
    }))));
  expect(routes.map((legs) => legs.length)).toEqual([2, 1]);
  for (const legs of routes) {
    for (const [badge, station, time] of legs) {
      expect(badge.right).toBeLessThan(station.left);
      expect(station.right).toBeLessThan(time.left);
      expect(station.left).toBeCloseTo(legs[0][1].left, 0);
      expect(time.right).toBeCloseTo(legs[0][2].right, 0);
    }
  }
  await expectTidy(page);
});
