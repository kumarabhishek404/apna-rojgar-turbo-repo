"use client";

import { useEffect, useMemo, useState } from "react";
import {
  Check,
  Copy,
  MapPin,
  MessageCircle,
  Phone,
  Star,
  UserSearch,
  Users,
} from "lucide-react";
import { apiRequest } from "@/lib/auth";
import WhatsappComposerDialog from "@/components/webapp/admin/WhatsappComposerDialog";
import {
  copyText,
  localizedLabel,
  localizedSkillList,
  stringValue,
  type AdminService,
} from "./adminServiceShared";
import { openWhatsappUserChat } from "@/lib/newUserWhatsappWelcome";
import {
  WORKER_WORK_TEMPLATES,
  buildWorkerWorkMessage,
  type WorkerWorkContext,
  type WorkerWorkTemplateId,
} from "@/lib/serviceWorkerWhatsapp";

type Translate = (key: string, fallback?: string) => string;

type MatchedSkill = {
  requirement: string;
  requirementLabel?: string;
  workerSkill: string;
  workerSkillLabel?: string;
  similarity: number;
  workerPay?: number | null;
  offeredPay?: number | null;
  count?: number;
};

type MatchWorker = {
  _id: string;
  name?: string;
  mobile?: string;
  countryCode?: string;
  role?: string;
  gender?: string;
  address?: string;
  district?: string;
  profilePicture?: string;
  rating?: { average?: number; count?: number };
};

export type ServiceMatch = {
  score: number;
  skillScore: number;
  locationScore: number;
  payScore: number;
  distanceKm?: number | null;
  sameDistrict?: boolean;
  alreadyApplied?: boolean;
  matchedSkills: MatchedSkill[];
  worker: MatchWorker;
};

type MatchResponse = {
  data?: {
    matches?: ServiceMatch[];
    total?: number;
  };
};

export function useServiceMatches(serviceId: string, enabled: boolean) {
  const [attempt, setAttempt] = useState(0);
  const [settledAttempt, setSettledAttempt] = useState(-1);
  const [matches, setMatches] = useState<ServiceMatch[]>([]);
  const [total, setTotal] = useState(0);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!enabled || settledAttempt === attempt) return;
    let cancelled = false;
    const current = attempt;

    apiRequest<MatchResponse>(`/admin/services/${serviceId}/matches`)
      .then((res) => {
        if (cancelled) return;
        const rows = Array.isArray(res?.data?.matches) ? res.data.matches : [];
        setMatches(rows);
        setTotal(Number(res?.data?.total) || rows.length);
        setError("");
        setSettledAttempt(current);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setError(
          err instanceof Error
            ? err.message
            : "Could not load matching workers.",
        );
        setSettledAttempt(current);
      });

    return () => {
      cancelled = true;
    };
  }, [enabled, serviceId, attempt, settledAttempt]);

  const loading = enabled && settledAttempt !== attempt;
  const status: "idle" | "loading" | "ready" | "error" = loading
    ? "loading"
    : settledAttempt < 0
      ? "idle"
      : error
        ? "error"
        : "ready";

  return {
    status,
    matches,
    total,
    error,
    retry: () => {
      setError("");
      setAttempt((value) => value + 1);
    },
  };
}

function initialOf(name?: string) {
  return (name || "?").trim().slice(0, 1).toUpperCase() || "?";
}

function scoreTone(score: number) {
  if (score >= 80) return "bg-emerald-50 text-emerald-700 ring-emerald-200";
  if (score >= 60) return "bg-blue-50 text-blue-700 ring-blue-200";
  return "bg-amber-50 text-amber-700 ring-amber-200";
}

function scoreLabel(score: number, t: Translate) {
  if (score >= 80) return t("strongMatch", "Strong match");
  if (score >= 60) return t("goodMatch", "Good match");
  return t("possibleMatch", "Possible match");
}

function skillDisplay(t: Translate, skill: MatchedSkill) {
  return localizedSkillList(
    t,
    skill.requirement || skill.requirementLabel || skill.workerSkill,
  );
}

function workContext(
  service: AdminService,
  workTitle: string,
  match: ServiceMatch,
  t: Translate,
): WorkerWorkContext {
  return {
    workerName: match.worker.name,
    gender: match.worker.gender,
    workTitle,
    jobId: service.jobID,
    address: service.address,
    duration: service.duration,
    skills: (match.matchedSkills || []).map((skill) => ({
      label: skillDisplay(t, skill),
      payPerDay: skill.offeredPay,
    })),
  };
}

export default function ServiceMatchesTab({
  service,
  workTitle,
  matches,
  total,
  status,
  error,
  onRetry,
  onComposerOpenChange,
  t,
}: {
  service: AdminService;
  workTitle: string;
  matches: ServiceMatch[];
  total: number;
  status: "idle" | "loading" | "ready" | "error";
  error: string;
  onRetry: () => void;
  onComposerOpenChange?: (open: boolean) => void;
  t: Translate;
}) {
  const [composer, setComposer] = useState<{
    match: ServiceMatch;
    template: WorkerWorkTemplateId;
  } | null>(null);

  const openComposer = (match: ServiceMatch) => {
    setComposer({ match, template: "work_invite" });
    onComposerOpenChange?.(true);
  };

  const closeComposer = () => {
    setComposer(null);
    onComposerOpenChange?.(false);
  };

  const requirements = Array.isArray(service.requirements)
    ? service.requirements
    : [];

  const composerTemplates = useMemo(() => {
    if (!composer) return [];
    const ctx = workContext(service, workTitle, composer.match, t);
    return WORKER_WORK_TEMPLATES.map((template) => ({
      id: template.id,
      label: template.label,
      build: () => buildWorkerWorkMessage(template.id, ctx),
    }));
  }, [composer, service, workTitle, t]);

  const sendDirect = (match: ServiceMatch, template: WorkerWorkTemplateId) => {
    const text = buildWorkerWorkMessage(
      template,
      workContext(service, workTitle, match, t),
    );
    openWhatsappUserChat(match.worker.countryCode, match.worker.mobile, text);
  };

  return (
    <div className="space-y-4">
      <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
        <div className="flex items-start gap-3">
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#eef3ff] text-[#22409a]">
            <UserSearch size={18} />
          </span>
          <div className="min-w-0">
            <h4 className="text-sm font-bold text-slate-900">
              {t("workerMatches", "Workers who fit this work")}
            </h4>
            <p className="mt-1 text-sm leading-relaxed text-slate-600">
              {t(
                "workerMatchesHelp",
                "Ranked by skill, address, and pay per day. The closest fit is first. WhatsApp opens with a message already written for this work.",
              )}
            </p>
          </div>
        </div>
        {requirements.length > 0 ? (
          <div className="mt-3 flex flex-wrap gap-2">
            {requirements.map((req, index) => {
              const name = String(req.name || "");
              const pay = Number(req.payPerDay);
              return (
                <span
                  key={String(req._id || index)}
                  className="rounded-full bg-slate-50 px-2.5 py-1 text-xs font-semibold text-slate-700 ring-1 ring-slate-200"
                >
                  {localizedSkillList(t, name)}
                  {pay > 0 ? ` · ₹${pay}/day` : ""}
                  {req.count ? ` · ${String(req.count)}` : ""}
                </span>
              );
            })}
            {service.address ? (
              <span className="inline-flex max-w-full items-center gap-1 rounded-full bg-slate-50 px-2.5 py-1 text-xs font-semibold text-slate-700 ring-1 ring-slate-200">
                <MapPin size={12} className="shrink-0" />
                <span className="truncate">{service.address}</span>
              </span>
            ) : null}
          </div>
        ) : null}
      </div>

      {status === "loading" || status === "idle" ? (
        <div className="grid gap-3 md:grid-cols-2">
          {[0, 1, 2, 3].map((key) => (
            <div
              key={key}
              className="h-44 animate-pulse rounded-2xl border border-slate-200 bg-white"
            />
          ))}
        </div>
      ) : null}

      {status === "error" ? (
        <div className="rounded-2xl border border-red-200 bg-red-50 p-5 text-sm text-red-700">
          <p className="font-semibold">
            {error || t("matchesLoadFailed", "Could not load matching workers.")}
          </p>
          <button
            type="button"
            onClick={onRetry}
            className="mt-3 rounded-lg bg-white px-3 py-1.5 text-xs font-bold text-red-700 ring-1 ring-red-200 hover:bg-red-100"
          >
            {t("retry", "Try again")}
          </button>
        </div>
      ) : null}

      {status === "ready" && matches.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-10 text-center">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-slate-100 text-slate-400">
            <Users size={22} />
          </div>
          <p className="mt-3 text-sm font-semibold text-slate-700">
            {requirements.length === 0
              ? t(
                  "matchesNoRequirements",
                  "Add a skill on this work before matching workers.",
                )
              : t("matchesEmpty", "No active workers match these skills yet.")}
          </p>
        </div>
      ) : null}

      {status === "ready" && matches.length > 0 ? (
        <>
          <p className="text-xs font-semibold uppercase tracking-wide text-slate-400">
            {total > matches.length
              ? t(
                  "matchesShowingTop",
                  `Showing the top ${matches.length} of ${total} matches`,
                )
              : t("matchesShowing", `${matches.length} matches`)}
          </p>
          <div className="grid gap-3 md:grid-cols-2">
            {matches.map((match) => {
              const worker = match.worker;
              const phone = String(worker.mobile || "").replace(/\D/g, "");
              const countryCode =
                String(worker.countryCode || "91").replace(/\D/g, "") || "91";
              const alreadyInternational =
                phone.startsWith(countryCode) && phone.length > 10;
              const displayMobile = phone
                ? alreadyInternational
                  ? `+${phone}`
                  : `+${countryCode} ${phone}`
                : "";
              const tel = phone
                ? `tel:+${alreadyInternational ? phone : `${countryCode}${phone}`}`
                : "";
              return (
                <article
                  key={worker._id}
                  className="flex flex-col rounded-2xl border border-slate-200 bg-white p-4 shadow-sm"
                >
                  <div className="flex items-start gap-3">
                    {worker.profilePicture ? (
                      <img
                        src={worker.profilePicture}
                        alt={worker.name || "Worker"}
                        className="h-11 w-11 rounded-full object-cover ring-1 ring-slate-200"
                      />
                    ) : (
                      <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-[#22409a] to-[#4a6fe0] text-sm font-bold text-white">
                        {initialOf(worker.name)}
                      </div>
                    )}
                    <div className="min-w-0 flex-1">
                      <div className="flex items-start justify-between gap-2">
                        <p className="truncate font-bold text-slate-900">
                          {worker.name || t("unknownUser", "Unknown user")}
                        </p>
                        <span
                          className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-bold ring-1 ${scoreTone(match.score)}`}
                        >
                          {match.score}%
                        </span>
                      </div>
                      <div className="mt-1 flex flex-wrap items-center gap-1.5">
                        <span className="rounded-full bg-[#eef3ff] px-2 py-0.5 text-[11px] font-semibold text-[#22409a]">
                          {localizedLabel(t, worker.role)}
                        </span>
                        <span className="text-[11px] font-semibold text-slate-500">
                          {scoreLabel(match.score, t)}
                        </span>
                        {match.alreadyApplied ? (
                          <span className="rounded-full bg-amber-50 px-2 py-0.5 text-[11px] font-semibold text-amber-700">
                            {t("alreadyApplied", "Already applied")}
                          </span>
                        ) : null}
                      </div>
                    </div>
                  </div>

                  <div className="mt-3 space-y-1.5">
                    {(match.matchedSkills || []).map((skill) => (
                      <p
                        key={`${skill.requirement}-${skill.workerSkill}`}
                        className="text-sm text-slate-700"
                      >
                        <span className="font-semibold text-slate-900">
                          {skillDisplay(t, skill)}
                        </span>
                        {skill.offeredPay ? (
                          <span className="text-emerald-700">
                            {" "}
                            · ₹{skill.offeredPay}/day
                          </span>
                        ) : null}
                        {skill.workerPay ? (
                          <span className="text-slate-500">
                            {" "}
                            · {t("asks", "asks")} ₹{skill.workerPay}
                          </span>
                        ) : null}
                      </p>
                    ))}
                    {displayMobile ? (
                      <p className="flex items-center gap-1.5 text-sm text-slate-700">
                        <Phone size={14} className="shrink-0 text-slate-400" />
                        <span className="font-medium tabular-nums">{displayMobile}</span>
                        <CopyNumber value={displayMobile} />
                      </p>
                    ) : null}
                    <p className="flex items-start gap-1.5 text-sm text-slate-600">
                      <MapPin size={14} className="mt-0.5 shrink-0 text-slate-400" />
                      <span>
                        {stringValue(worker.address)}
                        {match.sameDistrict
                          ? ` · ${t("sameArea", "Same area")}`
                          : ""}
                        {match.distanceKm != null
                          ? ` · ${match.distanceKm} km`
                          : ""}
                      </span>
                    </p>
                    {worker.rating?.count ? (
                      <p className="inline-flex items-center gap-1 text-xs font-semibold text-amber-700">
                        <Star size={12} className="fill-amber-400 text-amber-400" />
                        {Number(worker.rating.average || 0).toFixed(1)}
                        <span className="font-medium text-slate-400">
                          ({worker.rating.count})
                        </span>
                      </p>
                    ) : null}
                  </div>

                  <div className="mt-3 grid grid-cols-3 gap-2">
                    <Meter label={t("skill", "Skill")} value={match.skillScore} />
                    <Meter label={t("place", "Place")} value={match.locationScore} />
                    <Meter label={t("pay", "Pay")} value={match.payScore} />
                  </div>

                  <div className="mt-3 flex flex-col gap-2">
                    <button
                      type="button"
                      disabled={!phone}
                      onClick={() => sendDirect(match, "work_invite")}
                      className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-[#25D366] px-3 py-2 text-sm font-bold text-white transition hover:bg-[#1fb857] disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      <MessageCircle size={15} />
                      {t("sendOnWhatsapp", "Send on WhatsApp")}
                    </button>
                    <div className="grid grid-cols-3 gap-2">
                      <button
                        type="button"
                        disabled={!phone}
                        onClick={() => sendDirect(match, "connect")}
                        className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-white px-2 py-2 text-xs font-semibold text-slate-700 transition hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        {t("connect", "Connect")}
                      </button>
                      {tel ? (
                        <a
                          href={tel}
                          className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-white px-2 py-2 text-xs font-semibold text-slate-700 transition hover:bg-slate-50"
                        >
                          <Phone size={14} />
                          {t("call", "Call")}
                        </a>
                      ) : (
                        <span className="inline-flex items-center justify-center rounded-xl border border-dashed border-slate-200 px-2 py-2 text-xs text-slate-400">
                          {t("noMobile", "No mobile")}
                        </span>
                      )}
                      <button
                        type="button"
                        onClick={() => openComposer(match)}
                        className="inline-flex items-center justify-center rounded-xl px-2 py-2 text-xs font-semibold text-[#22409a] hover:bg-[#eef3ff]"
                      >
                        {t("editMessage", "Edit message")}
                      </button>
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        </>
      ) : null}

      {composer ? (
        <WhatsappComposerDialog
          key={`${composer.match.worker._id}-${composer.template}`}
          recipientName={composer.match.worker.name}
          countryCode={composer.match.worker.countryCode}
          mobile={composer.match.worker.mobile}
          templates={composerTemplates}
          initialTemplateId={composer.template}
          onClose={closeComposer}
        />
      ) : null}
    </div>
  );
}

function CopyNumber({ value }: { value: string }) {
  const [copied, setCopied] = useState(false);

  return (
    <button
      type="button"
      onClick={() => {
        void copyText(value).then((ok) => {
          if (!ok) return;
          setCopied(true);
          window.setTimeout(() => setCopied(false), 1500);
        });
      }}
      title={copied ? "Copied" : "Copy to clipboard"}
      aria-label={copied ? "Copied" : "Copy mobile number"}
      className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-slate-400 transition hover:bg-slate-100 hover:text-[#22409a]"
    >
      {copied ? (
        <Check size={13} className="text-emerald-600" />
      ) : (
        <Copy size={13} />
      )}
    </button>
  );
}

function Meter({ label, value }: { label: string; value: number }) {
  const width = Math.max(0, Math.min(100, Number(value) || 0));
  return (
    <div>
      <div className="flex items-center justify-between text-[10px] font-semibold uppercase tracking-wide text-slate-400">
        <span>{label}</span>
        <span>{width}</span>
      </div>
      <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-slate-100">
        <div
          className="h-full rounded-full bg-[#22409a]"
          style={{ width: `${width}%` }}
        />
      </div>
    </div>
  );
}
