import { afterAll, beforeAll, expect, it } from "vitest";
import { startMediaEndpointFixture, type MediaEndpointFixture } from "./support/media-endpoint-fixture.ts";

const ERROR_SHELL = `<script setup lang="ts">
import { useError } from "resuxjs"

const error = useError()
</script>

<template>
  <main>
    <h1 data-status-message>{{ error?.statusMessage }}</h1>
    <p data-error-message>{{ error?.message }}</p>
  </main>
</template>
`;

let custom: MediaEndpointFixture;
let bare: MediaEndpointFixture;
let api: MediaEndpointFixture;
let customHtml = "";
let customStatus = 0;
let bareHtml = "";
let bareStatus = 0;
let apiBody = "";
let apiStatus = 0;

beforeAll(async () => {
  custom = await startMediaEndpointFixture(
    "error-status-message-custom",
    { "error.vue": ERROR_SHELL },
    {
      page: `<template><main>never</main></template>
<script setup lang="ts">
import { createError } from "resuxjs"
throw createError({ statusCode: 404, statusMessage: "Record not found here", message: "Record not found" })
</script>`,
    },
  );
  const customResponse = await fetch(`${custom.base}/`);
  customStatus = customResponse.status;
  customHtml = await customResponse.text();

  bare = await startMediaEndpointFixture(
    "error-status-message-bare",
    { "error.vue": ERROR_SHELL },
    {
      page: `<template><main>never</main></template>
<script setup lang="ts">
import { createError } from "resuxjs"
throw createError({ statusCode: 404 })
</script>`,
    },
  );
  const bareResponse = await fetch(`${bare.base}/`);
  bareStatus = bareResponse.status;
  bareHtml = await bareResponse.text();

  api = await startMediaEndpointFixture("error-status-message-api", {
    "server/api/nope.get.ts": `export default defineEventHandler(() => {
  throw createError({ statusCode: 404, statusMessage: "Gone Fishing", message: "no such record" });
});
`,
  });
  const apiResponse = await fetch(`${api.base}/api/nope`);
  apiStatus = apiResponse.status;
  apiBody = await apiResponse.text();
}, 180_000);

afterAll(async () => {
  await custom.close();
  await bare.close();
  await api.close();
});

it("renders the statusMessage and message a page threw", () => {
  expect(customStatus).toBe(404);
  expect(customHtml).toContain("Record not found here");
  expect(customHtml).toContain("Record not found");
});

it("keeps the reason phrase when a page threw only a status", () => {
  expect(bareStatus).toBe(404);
  expect(bareHtml).toContain("Not Found");
  expect(bareHtml).toContain("Resux error");
});

it("keeps a server handler's statusMessage", () => {
  expect(apiStatus).toBe(404);
  expect(JSON.parse(apiBody).statusMessage).toBe("Gone Fishing");
  expect(JSON.parse(apiBody).message).toBe("no such record");
});

it("never puts a stack in the error page for a production build", () => {
  expect(customHtml).not.toContain("at __rx_setup");
  expect(customHtml).not.toContain("status-message-custom/pages");
});
