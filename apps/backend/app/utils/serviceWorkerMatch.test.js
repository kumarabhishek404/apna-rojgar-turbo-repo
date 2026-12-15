import assert from "node:assert/strict";
import test from "node:test";
import {
  distanceKm,
  locationFit,
  normalizeRequirements,
  payFitScore,
  rankWorkersForService,
  relatedSkillSlugs,
  skillSimilarity,
} from "./serviceWorkerMatch.js";

const ahmedabad = { type: "Point", coordinates: [72.5714, 23.0225] };
const nearby = { type: "Point", coordinates: [72.6, 23.05] };
const far = { type: "Point", coordinates: [77.209, 28.6139] };

test("treats the same skill slug as a perfect match, including case and punctuation", () => {
  assert.equal(skillSimilarity("khad", "khad"), 1);
  assert.equal(skillSimilarity("Khad", "khad"), 1);
  assert.equal(skillSimilarity("fieldPreparation", "field_preparation"), 1);
});

test("relates plural and label twins, and ignores unrelated skills", () => {
  assert.ok(skillSimilarity("mason", "masons") >= 0.9);
  assert.equal(skillSimilarity("khad", "cashier"), 0);
  assert.equal(skillSimilarity("katai", "harvesting"), 0);
});

test("keeps only skill slugs that overlap a requirement", () => {
  const slugs = relatedSkillSlugs(
    ["khad", "masons", "cashier", ""],
    [{ name: "khad", payPerDay: 500, count: 1 }, { name: "mason" }],
  );
  assert.ok(slugs.includes("khad"));
  assert.ok(slugs.includes("masons"));
  assert.equal(slugs.includes("cashier"), false);
});

test("scores a daily rate next to the offer above a rate far above it", () => {
  assert.equal(payFitScore(500, 500), 100);
  assert.equal(payFitScore(480, 500), 100);
  assert.ok(payFitScore(2000, 500) < payFitScore(500, 500));
  assert.equal(payFitScore(null, 500), 50);
});

test("ignores the stored 0,0 placeholder when measuring distance", () => {
  assert.equal(
    distanceKm(
      { type: "Point", coordinates: [0, 0] },
      ahmedabad,
    ),
    null,
  );
  const km = distanceKm(ahmedabad, nearby);
  assert.ok(km != null && km < 20);
});

test("ranks a same-district worker with matching pay above a distant expensive one", () => {
  const service = {
    requirements: [{ name: "khad", count: 1, payPerDay: 500 }],
    address: "NH 56, Gujarat",
    district: "Ahmedabad",
    geoLocation: ahmedabad,
  };
  const closeFit = {
    _id: "w-close",
    name: "Raju",
    role: "WORKER",
    address: "Ahmedabad, Gujarat",
    district: "Ahmedabad",
    geoLocation: nearby,
    skills: [{ skill: "khad", pricePerDay: 500 }],
    mobile: "9876543210",
  };
  const farExpensive = {
    _id: "w-far",
    name: "Amit",
    role: "WORKER",
    address: "Delhi",
    district: "Delhi",
    geoLocation: far,
    skills: [{ skill: "khad", pricePerDay: 2000 }],
  };
  const wrongSkill = {
    _id: "w-other",
    name: "Cashier",
    role: "WORKER",
    district: "Ahmedabad",
    geoLocation: nearby,
    skills: [{ skill: "cashier", pricePerDay: 500 }],
  };

  const { matches, total } = rankWorkersForService({
    service,
    workers: [farExpensive, wrongSkill, closeFit],
  });

  assert.equal(total, 2);
  assert.equal(matches.length, 2);
  assert.equal(matches[0].worker._id, "w-close");
  assert.ok(matches[0].score > matches[1].score);
  assert.equal(matches[0].sameDistrict, true);
  assert.equal(matches[0].matchedSkills[0].requirementLabel, "Fertilizer Work");
  assert.equal(matches.some((row) => row.worker._id === "w-other"), false);
});

test("gives a worker who covers every requirement a higher skill score", () => {
  const service = {
    requirements: [
      { name: "khad", count: 1, payPerDay: 500 },
      { name: "sichai", count: 1, payPerDay: 500 },
    ],
    district: "Ahmedabad",
    geoLocation: ahmedabad,
    address: "Ahmedabad",
  };
  const both = {
    _id: "both",
    name: "Both",
    district: "Ahmedabad",
    geoLocation: nearby,
    skills: [
      { skill: "khad", pricePerDay: 500 },
      { skill: "sichai", pricePerDay: 500 },
    ],
  };
  const one = {
    _id: "one",
    name: "One",
    district: "Ahmedabad",
    geoLocation: nearby,
    skills: [{ skill: "khad", pricePerDay: 500 }],
  };

  const { matches } = rankWorkersForService({ service, workers: [one, both] });
  assert.equal(matches[0].worker._id, "both");
  assert.ok(matches[0].skillScore > matches[1].skillScore);
});

test("marks workers who already applied", () => {
  const { matches } = rankWorkersForService({
    service: {
      requirements: [{ name: "khad", payPerDay: 500, count: 1 }],
      district: "",
      address: "",
    },
    workers: [
      {
        _id: "applied",
        name: "Applied",
        skills: [{ skill: "khad", pricePerDay: 500 }],
      },
    ],
    appliedIds: ["applied"],
  });
  assert.equal(matches[0].alreadyApplied, true);
});

test("reads requirement name, count, and pay", () => {
  assert.deepEqual(
    normalizeRequirements([
      { name: "khad", count: 2, payPerDay: 500 },
      { skill: "mason" },
      { name: "" },
    ]),
    [
      { name: "khad", count: 2, payPerDay: 500 },
      { name: "mason", count: 1, payPerDay: 0 },
    ],
  );
});

test("same district lifts location even when coordinates are missing", () => {
  const same = locationFit({
    serviceDistrict: "Ahmedabad",
    workerDistrict: "Ahmedabad",
    serviceAddress: "Shakrauli, Gujarat",
    workerAddress: "Navrangpura, Gujarat",
  });
  const other = locationFit({
    serviceDistrict: "Ahmedabad",
    workerDistrict: "Delhi",
    serviceAddress: "Gujarat",
    workerAddress: "Delhi",
  });
  assert.equal(same.sameDistrict, true);
  assert.ok(same.score > other.score);
  assert.equal(same.distanceKm, null);
});
