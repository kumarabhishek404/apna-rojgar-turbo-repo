/**
 * Pre-written WhatsApp messages an admin can send to a work's employer
 * from the registered-services details popup. WhatsApp markup (*bold*) is used.
 */

export type EmployerWhatsappTemplateId =
  | "follow_up"
  | "need_more_applicants"
  | "requirement_fulfilled"
  | "cancelled"
  | "reactivated"
  | "custom";

export type EmployerWhatsappContext = {
  employerName?: string;
  workTitle: string;
  jobId?: string;
  address?: string;
  applicantCount: number;
  /** Current paid-promotion price in rupees, when the config has loaded. */
  promotionAmount?: number;
  gender?: string;
};

export type EmployerWhatsappTemplate = {
  id: EmployerWhatsappTemplateId;
  label: string;
  build: (ctx: EmployerWhatsappContext) => string;
};

function firstName(name?: string) {
  const first = String(name || "")
    .trim()
    .split(/\s+/)
    .find(Boolean);
  return first || "sir";
}

function honorific(gender?: string) {
  const value = String(gender || "").trim().toLowerCase();
  if (value === "female" || value === "f") return "Mam";
  return "Sir";
}

function greeting(name?: string, gender?: string) {
  const who = firstName(name);
  const title = honorific(gender);
  if (!who || who.toLowerCase() === "sir") return `*${title}*`;
  return `*${who} ${title}*`;
}

function workLine(ctx: EmployerWhatsappContext) {
  const id = ctx.jobId && ctx.jobId !== "-" ? ` (Job ID: *${ctx.jobId}*)` : "";
  return `*${ctx.workTitle}*${id}`;
}

const SIGN_OFF = `— टीम *अपना रोजगार* 🙏`;

function rupee(amount?: number) {
  const value = Number(amount);
  return Number.isFinite(value) && value > 0 ? `₹${value}` : "";
}

export const EMPLOYER_WHATSAPP_TEMPLATES: EmployerWhatsappTemplate[] = [
  {
    id: "follow_up",
    label: "Follow-up",
    build: (ctx) =>
      [
        `नमस्ते ${greeting(ctx.employerName, ctx.gender)}! 🙏`,
        ``,
        `आपने *अपना रोजगार* पर ${workLine(ctx)} पोस्ट किया था।`,
        ctx.applicantCount > 0
          ? `अब तक *${ctx.applicantCount}* लोग अप्लाई कर चुके हैं — ऐप में जाकर प्रोफ़ाइल देखें और सही वर्कर को *सेलेक्ट* करें।`
          : `क्या आपको अभी भी वर्कर की ज़रूरत है? हम आपकी मदद करना चाहते हैं।`,
        ``,
        `कोई दिक्कत हो तो इसी नंबर पर बताइए।`,
        ``,
        SIGN_OFF,
      ].join("\n"),
  },
  {
    id: "need_more_applicants",
    label: "Paid promotion",
    build: (ctx) => {
      const price = rupee(ctx.promotionAmount);
      return [
        `नमस्ते ${greeting(ctx.employerName, ctx.gender)}! 🙏`,
        ``,
        `आपका ${workLine(ctx)} *अपना रोजगार* पर लाइव है।`,
        ctx.applicantCount > 0
          ? `अभी तक *${ctx.applicantCount}* अप्लाई आए हैं।`
          : `अभी तक कोई अप्लाई नहीं आया है।`,
        ``,
        price ? `*पेड प्रमोशन — ${price}*` : `*पेड प्रमोशन*`,
        `इससे आपकी ज़रूरत और ज़्यादा वर्कर तक पहुँच *सकती* है। — मौका बढ़ता है।`,
        ``,
        price ? `*${price} में हम ये करेंगे:*` : `*हम ये करेंगे:*`,
        `• इस काम को ऐप में *15 दिन* के लिए *फ़ीचर* करेंगे`,
        `• आपकी ज़रूरत का *पोस्टर* बनाकर हमारे *सोशल मीडिया* पर डालेंगे`,
        `• इसे हमारे *WhatsApp ग्रुप* में शेयर करेंगे`,
        ``,
        `अगर आप यह प्रमोशन करवाना चाहते हैं, तो इसी चैट पर *हाँ* लिखें।`,
        ``,
        SIGN_OFF,
      ].join("\n");
    },
  },
  {
    id: "requirement_fulfilled",
    label: "Requirement filled?",
    build: (ctx) => {
      const jobId =
        ctx.jobId && ctx.jobId !== "-" ? ctx.jobId : "";
      return [
        `नमस्ते ${greeting(ctx.employerName, ctx.gender)}! 🙏`,
        ``,
        `आपने *अपना रोजगार (Apna Rojgar)* ऐप पर ${ctx.workTitle || "काम"} के लिए एक जॉब पोस्ट की थी।`,
        ``,
        jobId ? `📌 *Job ID:* ${jobId}` : "",
        jobId ? `` : "",
        `हम आपसे जानना चाहते हैं कि क्या आपकी यह आवश्यकता पूरी हो गई है? क्या आपको सही वर्कर मिल गया है?`,
        ``,
        `कृपया हमें अपना फीडबैक जरूर दें। इससे हमें आपकी बेहतर सहायता करने और Apna Rojgar की सेवाओं को बेहतर बनाने में मदद मिलेगी। 😊`,
        ``,
        `धन्यवाद!`,
        `*Team Apna Rojgar* 🤝`,
      ]
        .filter((line, index, lines) => !(line === "" && lines[index - 1] === ""))
        .join("\n");
    },
  },
  {
    id: "cancelled",
    label: "Work cancelled",
    build: (ctx) =>
      [
        `नमस्ते ${greeting(ctx.employerName, ctx.gender)}! 🙏`,
        ``,
        `आपका ${workLine(ctx)} *अपना रोजगार* पर *रद्द (Cancel)* कर दिया गया है।`,
        ``,
        `अगर यह गलती से हुआ है या आप काम दोबारा चालू करवाना चाहते हैं, तो कृपया इसी नंबर पर बताइए — हम तुरंत *री-एक्टिवेट* कर देंगे।`,
        ``,
        SIGN_OFF,
      ].join("\n"),
  },
  {
    id: "reactivated",
    label: "Work re-activated",
    build: (ctx) =>
      [
        `नमस्ते ${greeting(ctx.employerName, ctx.gender)}! 🙏`,
        ``,
        `आपका ${workLine(ctx)} *अपना रोजगार* पर फिर से *चालू (Active)* कर दिया गया है।`,
        ``,
        `अब वर्कर दोबारा आपके काम पर अप्लाई कर सकेंगे। ऐप में जाकर अप्लाई देखते रहें।`,
        ``,
        SIGN_OFF,
      ].join("\n"),
  },
  {
    id: "custom",
    label: "Blank message",
    build: (ctx) => `नमस्ते ${greeting(ctx.employerName, ctx.gender)}! 🙏\n\n`,
  },
];

/** Picks the most useful template for the service's current state. */
export function defaultEmployerWhatsappTemplate(
  status?: string,
  applicantCount = 0,
): EmployerWhatsappTemplateId {
  const key = String(status || "").toUpperCase();
  if (key === "CANCELLED") return "cancelled";
  if (key === "HIRING" && applicantCount === 0) return "need_more_applicants";
  return "follow_up";
}

export function buildEmployerWhatsappMessage(
  id: EmployerWhatsappTemplateId,
  ctx: EmployerWhatsappContext,
) {
  const template =
    EMPLOYER_WHATSAPP_TEMPLATES.find((item) => item.id === id) ||
    EMPLOYER_WHATSAPP_TEMPLATES[0];
  return template.build(ctx);
}
