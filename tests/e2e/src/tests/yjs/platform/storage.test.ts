import { expect, test } from "@playwright/test";
import { openTestPage } from "../../../utils";

const TEST_URL = "http://localhost:3100/yjs/platform";

test("loads a hosted room from Neon through getInitialStorage", async () => {
    const room = `platform-db-hosted-initial-${Date.now()}-${crypto.randomUUID()}`;
    const testUrl = `${TEST_URL}?room=${room}`;

    const firstPage = await openTestPage(testUrl);

    await firstPage.waitForSelector("#storage");
    await expect
        .poll(async () => JSON.parse(await firstPage.locator("#storage").innerText()))
        .toHaveLength(1);

    await firstPage.click("#button-add-message");
    await expect
        .poll(async () => JSON.parse(await firstPage.locator("#storage").innerText()))
        .toHaveLength(2);

    await firstPage.close();

    const reloaded = await openTestPage(testUrl);

    await reloaded.waitForSelector("#storage");
    await expect
        .poll(async () => JSON.parse(await reloaded.locator("#storage").innerText()))
        .toHaveLength(2);

    await reloaded.close();
});
