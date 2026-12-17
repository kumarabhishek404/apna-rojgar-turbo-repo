/**
 * Pre-written WhatsApp messages an admin sends to a matched worker
 * from the service details Matches tab.
 */

export type WorkerWorkTemplateId = "work_invite" | "connect" | "custom";

export type WorkerWorkSkill = {
  label: string;
  payPerDay?: number | null;
};

export type WorkerWorkContext = {
  workerName?: string;
  gender?: string;
  workTitle: string;
  jobId?: string;
  address?: string;
  duration?: number | string | null;
  skills: WorkerWorkSkill[];
};

export type WorkerWorkTemplate = {
  id: WorkerWorkTemplateId;
  label: string;
  build: (ctx: WorkerWorkContext) => string;
};

const SIGN_OFF = `— टीम *अपना रोजगार* 🙏`;

function firstName(name?: string) {
  const first = String(name || "")
    .trim()
    .split(/\s+/)
    .find(Boolean);
  return first || "";
}

function honorific(gender?: string) {
  const value = String(gender || "").trim().toLowerCase();
  if (value === "female" || value === "f") return "Mam";
  return "Sir";
}

function greeting(name?: string, gender?: string) {
  const who = firstName(name);
  const title = honorific(gender);
  if (!who || who.toLowerCase() === "unnamed") return `*${title}*`;
  return `*${who} ${title}*`;
}

function workLine(ctx: WorkerWorkContext) {
  const id =
    ctx.jobId && ctx.jobId !== "-" ? ` (Job ID: *${ctx.jobId}*)` : "";
  return `*${ctx.workTitle || "काम"}*${id}`;
}

function skillLines(skills: WorkerWorkSkill[]) {
  const rows = (skills || []).filter((skill) => skill.label);
  if (!rows.length) return "";
  return rows
    .map((skill) => {
      const pay =
        skill.payPerDay && Number(skill.payPerDay) > 0
          ? ` — *₹${skill.payPerDay}/दिन*`
          : "";
      return `• *${skill.label}*${pay}`;
    })
    .join("\n");
}

function placeLine(address?: string) {
  const place = String(address || "").trim();
  if (!place || place === "-") return "";
  return `पता: *${place}*`;
}

function durationLine(duration?: number | string | null) {
  const days = Number(duration);
  if (!Number.isFinite(days) || days <= 0) return "";
  return `समय: *${days} दिन*`;
}

export const WORKER_WORK_TEMPLATES: WorkerWorkTemplate[] = [
  {
    id: "work_invite",
    label: "Work details",
    build: (ctx) => {
      const lines = [
        `नमस्ते ${greeting(ctx.workerName, ctx.gender)}! 🙏`,
        ``,
        `*अपना रोजगार* पर आपके स्किल के हिसाब से एक काम है:`,
        ``,
        workLine(ctx),
      ];
      const skills = skillLines(ctx.skills);
      const place = placeLine(ctx.address);
      const duration = durationLine(ctx.duration);
      if (skills) lines.push(skills);
      if (place) lines.push(place);
      if (duration) lines.push(duration);
      lines.push(
        ``,
        `अगर आप यह काम करना चाहते हैं, तो इसी चैट पर *हाँ* लिखें। हम आपको काम देने वाले से जोड़ देंगे।`,
        ``,
        SIGN_OFF,
      );
      return lines.join("\n");
    },
  },
  {
    id: "connect",
    label: "Connect",
    build: (ctx) =>
      [
        `नमस्ते ${greeting(ctx.workerName, ctx.gender)}! 🙏`,
        ``,
        `हम *अपना रोजगार* टीम से हैं। आपके स्किल और जगह के हिसाब से एक काम मिला है — ${workLine(ctx)}।`,
        ``,
        `क्या हम आपको इस काम के लिए जोड़ सकते हैं? *हाँ* लिखकर बताइए।`,
        ``,
        SIGN_OFF,
      ].join("\n"),
  },
  {
    id: "custom",
    label: "Blank message",
    build: (ctx) => `नमस्ते ${greeting(ctx.workerName, ctx.gender)}! 🙏\n\n`,
  },
];

export function buildWorkerWorkMessage(
  id: WorkerWorkTemplateId,
  ctx: WorkerWorkContext,
) {
  const template =
    WORKER_WORK_TEMPLATES.find((item) => item.id === id) ||
    WORKER_WORK_TEMPLATES[0];
  return template.build(ctx);
}
