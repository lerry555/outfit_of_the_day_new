"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {createOpenMeteoWeatherToolV2, matchesWeatherWindowV2} = require("./open_meteo_ports_v2");
const {userClockWindowV2} = require("./stylist_one_brain_engine_v2");

function toolFor({dates, rainYesterday = 0, snowYesterday = 0, snowDepth = 0, omitted = false}) {
  const hours = dates.flatMap((date) =>
    Array.from({length: 24}, (_, h) => date + "T" + String(h).padStart(2, "0") + ":00"));
  const blank = () => hours.map(() => 0);
  const seen = [];
  const tool = createOpenMeteoWeatherToolV2({
    fetchImpl: async (url) => {
      seen.push(new URL(url));
      const hourly = {time: hours, temperature_2m: hours.map((time) => Number(time.slice(11, 13))),
        apparent_temperature: hours.map(() => 26), weather_code: blank(),
        precipitation_probability: blank(), wind_speed_10m: blank(), wind_gusts_10m: hours.map(() => 32),
        rain: blank(), showers: blank(), snowfall: blank(), snow_depth: hours.map(() => snowDepth)};
      if (dates.length > 2) {
        hourly.rain[28] = rainYesterday;
        hourly.snowfall[28] = snowYesterday;
      }
      if (omitted) hourly.showers = null;
      return {ok: true, json: async () => ({timezone: "Europe/Bratislava", hourly})};
    },
  });
  return {tool, seen};
}

function target(time, day = "2026-07-14") {
  return {location: {providerId: "test", lat: 49, lng: 18},
    date: {dateKey: day}, timeWindow: userClockWindowV2(time)};
}

test("explicit time keeps only matching local forecast, not the whole evening or previous day", async () => {
  const {tool, seen} = toolFor({dates: ["2026-07-12", "2026-07-13", "2026-07-14"]});
  const request = target("V Martine dnes od 19:00 do 21:00.");
  const answer = await tool.getForecast(request);
  assert.deepEqual(answer.snapshot.localHours, [19, 20, 21]);
  assert.equal(answer.snapshot.minTempC, 19);
  assert.equal(answer.snapshot.maxTempC, 21);
  assert.equal(answer.snapshot.maxWindGustKph, 32);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].searchParams.get("start_date"), "2026-07-12");
  assert.equal(seen[0].searchParams.get("end_date"), "2026-07-14");
  assert.equal(matchesWeatherWindowV2(answer, request.timeWindow), true);
  assert.equal(matchesWeatherWindowV2(answer, userClockWindowV2("o 20:00")), false);
});

test("wet history and remaining snow are independent of new rain and snow", async () => {
  const dates = ["2026-07-12", "2026-07-13", "2026-07-14"];
  const dry = await toolFor({dates}).tool.getForecast(target("okolo 15:00"));
  const wet = await toolFor({dates, rainYesterday: 20, snowYesterday: 3, snowDepth: 0.1})
    .tool.getForecast(target("okolo 15:00"));
  assert.equal(dry.snapshot.recentRainMm, 0);
  assert.equal(wet.snapshot.recentRainMm, 20);
  assert.equal(wet.snapshot.recentSnowfallCm, 3);
  assert.equal(wet.snapshot.localSnowDepthM, 0.1);
  assert.equal(wet.snapshot.willRain, false);
  assert.equal(wet.snapshot.willSnow, false);
  assert.equal(wet.snapshot.representativeTempC, dry.snapshot.representativeTempC);
  const missing = await toolFor({dates, omitted: true}).tool.getForecast(target("okolo 15:00"));
  assert.equal(missing.snapshot.recentRainMm, null);
});

test("an explicit overnight range includes the next calendar date and not the wrong morning", async () => {
  const {tool, seen} = toolFor({dates: ["2026-07-12", "2026-07-13", "2026-07-14", "2026-07-15"]});
  const result = await tool.getForecast(target("od 23:00 do 01:00"));
  assert.deepEqual(result.snapshot.localHours, [23, 0, 1]);
  assert.equal(seen[0].searchParams.get("end_date"), "2026-07-15");
});

test("Slovak bare-hour answers keep exact time, not price, date or duration",()=>{
  for(const [text,hour] of [["V sobotu o 14.",14],["V sobotu o 14 idem na pohreb v Malibu.",14],["O 18 mám večeru.",18],["o 14 v Malibu",14],["okolo 17, v meste",17],["cca 8",8],["o 8 večer",20],["o 14:30",14]]){
    assert.equal(userClockWindowV2(text)?.startMinute, hour*60+(text.includes(":30")?30:0),text);
  }
  for(const text of ["o 14 eur","o 14 dní","o 14 hodín","o 14.5","o 25","14 rokov"]){
    assert.equal(userClockWindowV2(text),null,text);
  }
});
