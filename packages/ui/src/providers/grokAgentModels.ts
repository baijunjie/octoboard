import { agentModelMessages } from "./agentModelCopy";

/** Grok Build's settings of the model a subagent defined for another agent runs on: one for each tier of Claude's models, on
 * the row of Claude compatibility, and one for each family of Codex's, on that of Codex compatibility, each four as one
 * group, for `ProviderPresentation.settingGroups`. */
export const GROK_AGENT_MODEL_GROUPS = {
  claude_agent_models: { on: "claude_compatibility", settings: ["agent_model_haiku", "agent_model_sonnet", "agent_model_opus", "agent_model_fable"] },
  codex_agent_models: { on: "codex_compatibility", settings: ["agent_model_luna", "agent_model_terra", "agent_model_sol", "agent_model_astra"] },
} as const;

/** Grok's models are versions of one, at times with a faster variant, so there are no more to choose between. */
const CHOICES = { newest: "Grok", fast: "Grok Fast" } as const;

/** The messages of the group for Claude Code's subagents and its settings, by language. */
export const grokClaudeAgentModelMessages = agentModelMessages("grok", {
  group: "claude_agent_models",
  source: "Claude",
  models: { haiku: "Haiku", sonnet: "Sonnet", opus: "Opus", fable: "Fable" },
  choices: CHOICES,
  own: {
    ar: {
      explanation: "الوكيل الفرعي المعرَّف لـ {claude}، ومنه ما تتضمنه الإضافات، الذي يطلب أحد هذه النماذج يعمل في {agent} بأحدث إصدار يوفره الحساب من النموذج المقابل له.",
      "column.choice": "نموذج Grok",
    },
    de: {
      explanation: "Ein für {claude} definierter Subagent, auch aus einem Plugin, der eines dieser Modelle verlangt, läuft in {agent} mit der neuesten Version des zugeordneten Modells, die das Konto anbietet.",
      "column.choice": "Grok-Modell",
    },
    en: {
      explanation: "A subagent defined for {claude}, a plugin's included, that asks for one of these models runs in {agent} on the newest version the account offers of the model beside it.",
      "column.choice": "Grok model",
    },
    es: {
      explanation: "Un subagente definido para {claude}, incluidos los de los plugins, que pide uno de estos modelos usa en {agent} la versión más reciente que ofrece la cuenta del modelo correspondiente.",
      "column.choice": "Modelo de Grok",
    },
    fr: {
      explanation: "Un sous-agent défini pour {claude}, y compris dans un plugin, qui demande l’un de ces modèles utilise dans {agent} la version la plus récente que propose le compte du modèle associé.",
      "column.choice": "Modèle Grok",
    },
    hi: {
      explanation: "{claude} के लिए बनाया गया (प्लगइन का भी) जो सबएजेंट इनमें से कोई मॉडल माँगता है, वह {agent} में सामने वाले मॉडल के उस सबसे नए वर्शन पर चलता है जो अकाउंट में उपलब्ध है।",
      "column.choice": "Grok मॉडल",
    },
    id: {
      explanation: "Subagen yang dibuat untuk {claude}, termasuk dari plugin, dan meminta salah satu model ini berjalan di {agent} dengan versi terbaru yang ditawarkan akun dari model di sebelahnya.",
      "column.choice": "Model Grok",
    },
    it: {
      explanation: "Un subagente definito per {claude}, anche in un plugin, che richiede uno di questi modelli usa in {agent} la versione più recente offerta dall’account del modello corrispondente.",
      "column.choice": "Modello di Grok",
    },
    ja: {
      explanation: "{claude} 用に定義され（プラグインのものを含む）、これらのモデルを指定しているサブエージェントは、{agent} では対応するモデルのうちアカウントで使える最新のバージョンで動作します。",
      "column.choice": "Grok のモデル",
    },
    ko: {
      explanation: "{claude}용으로 정의되어(플러그인 포함) 이 모델 중 하나를 요청하는 하위 에이전트는 {agent}에서 옆에 지정된 모델 중 계정에서 제공하는 최신 버전으로 실행됩니다.",
      "column.choice": "Grok 모델",
    },
    pt: {
      explanation: "Um subagente definido para {claude}, inclusive em um plugin, que pede um destes modelos usa no {agent} a versão mais recente que a conta oferece do modelo ao lado.",
      "column.choice": "Modelo do Grok",
    },
    ru: {
      explanation: "Субагент, созданный для {claude} (в том числе из плагина) и запрашивающий одну из этих моделей, работает в {agent} на самой новой доступной учётной записи версии указанной рядом модели.",
      "column.choice": "Модель Grok",
    },
    th: {
      explanation: "เอเจนต์ย่อยที่กำหนดไว้สำหรับ {claude} รวมถึงของปลั๊กอิน และระบุโมเดลเหล่านี้ จะทำงานใน {agent} ด้วยเวอร์ชันล่าสุดที่บัญชีมีให้ของโมเดลที่จับคู่ไว้",
      "column.choice": "โมเดล Grok",
    },
    tr: {
      explanation: "{claude} için tanımlanan (eklentilerdekiler dahil) ve bu modellerden birini isteyen bir alt ajan, {agent} içinde yanındaki modelin hesabın sunduğu en yeni sürümüyle çalışır.",
      "column.choice": "Grok modeli",
    },
    vi: {
      explanation: "Tác tử con được định nghĩa cho {claude}, kể cả trong plugin, và yêu cầu một trong các mô hình này sẽ chạy trong {agent} bằng phiên bản mới nhất mà tài khoản có của mô hình bên cạnh.",
      "column.choice": "Mô hình Grok",
    },
    "zh-CN": {
      explanation: "为 {claude} 定义且指定以下模型的子智能体（包括插件中的），在 {agent} 中使用对应模型里账户可用的最新版本。",
      "column.choice": "Grok 模型",
    },
    "zh-TW": {
      explanation: "為 {claude} 定義且指定以下模型的子代理程式（包括外掛中的），在 {agent} 中使用對應模型裡帳號可用的最新版本。",
      "column.choice": "Grok 模型",
    },
  },
});

/** The messages of the group for Codex's subagents and its settings, by language. */
export const grokCodexAgentModelMessages = agentModelMessages("grok", {
  group: "codex_agent_models",
  source: "Codex",
  models: { luna: "Luna", terra: "Terra", sol: "Sol", astra: "Astra" },
  choices: CHOICES,
  own: {
    ar: {
      explanation: "الوكيل الفرعي المعرَّف لـ {codex} الذي يطلب أحد هذه النماذج، أيًا كان إصداره، يعمل في {agent} بأحدث إصدار يوفره الحساب من النموذج المقابل له.",
      "column.choice": "نموذج Grok",
    },
    de: {
      explanation: "Ein für {codex} definierter Subagent, der eines dieser Modelle in beliebiger Version verlangt, läuft in {agent} mit der neuesten Version des zugeordneten Modells, die das Konto anbietet.",
      "column.choice": "Grok-Modell",
    },
    en: {
      explanation: "A subagent defined for {codex} that asks for one of these models, whatever its version, runs in {agent} on the newest version the account offers of the model beside it.",
      "column.choice": "Grok model",
    },
    es: {
      explanation: "Un subagente definido para {codex} que pide uno de estos modelos, sea cual sea su versión, usa en {agent} la versión más reciente que ofrece la cuenta del modelo correspondiente.",
      "column.choice": "Modelo de Grok",
    },
    fr: {
      explanation: "Un sous-agent défini pour {codex} qui demande l’un de ces modèles, quelle que soit sa version, utilise dans {agent} la version la plus récente que propose le compte du modèle associé.",
      "column.choice": "Modèle Grok",
    },
    hi: {
      explanation: "{codex} के लिए बनाया गया जो सबएजेंट इनमें से कोई मॉडल माँगता है, चाहे उसका वर्शन कोई भी हो, वह {agent} में सामने वाले मॉडल के उस सबसे नए वर्शन पर चलता है जो अकाउंट में उपलब्ध है।",
      "column.choice": "Grok मॉडल",
    },
    id: {
      explanation: "Subagen yang dibuat untuk {codex} dan meminta salah satu model ini, apa pun versinya, berjalan di {agent} dengan versi terbaru yang ditawarkan akun dari model di sebelahnya.",
      "column.choice": "Model Grok",
    },
    it: {
      explanation: "Un subagente definito per {codex} che richiede uno di questi modelli, in qualsiasi versione, usa in {agent} la versione più recente offerta dall’account del modello corrispondente.",
      "column.choice": "Modello di Grok",
    },
    ja: {
      explanation: "{codex} 用に定義され、これらのモデルをバージョンを問わず指定しているサブエージェントは、{agent} では対応するモデルのうちアカウントで使える最新のバージョンで動作します。",
      "column.choice": "Grok のモデル",
    },
    ko: {
      explanation: "{codex}용으로 정의되어 이 모델 중 하나를 버전에 관계없이 요청하는 하위 에이전트는 {agent}에서 옆에 지정된 모델 중 계정에서 제공하는 최신 버전으로 실행됩니다.",
      "column.choice": "Grok 모델",
    },
    pt: {
      explanation: "Um subagente definido para {codex} que pede um destes modelos, seja qual for a versão, usa no {agent} a versão mais recente que a conta oferece do modelo ao lado.",
      "column.choice": "Modelo do Grok",
    },
    ru: {
      explanation: "Субагент, созданный для {codex} и запрашивающий одну из этих моделей любой версии, работает в {agent} на самой новой доступной учётной записи версии указанной рядом модели.",
      "column.choice": "Модель Grok",
    },
    th: {
      explanation: "เอเจนต์ย่อยที่กำหนดไว้สำหรับ {codex} และระบุโมเดลเหล่านี้ ไม่ว่าเวอร์ชันใด จะทำงานใน {agent} ด้วยเวอร์ชันล่าสุดที่บัญชีมีให้ของโมเดลที่จับคู่ไว้",
      "column.choice": "โมเดล Grok",
    },
    tr: {
      explanation: "{codex} için tanımlanan ve sürümü ne olursa olsun bu modellerden birini isteyen bir alt ajan, {agent} içinde yanındaki modelin hesabın sunduğu en yeni sürümüyle çalışır.",
      "column.choice": "Grok modeli",
    },
    vi: {
      explanation: "Tác tử con được định nghĩa cho {codex} và yêu cầu một trong các mô hình này, bất kể phiên bản nào, sẽ chạy trong {agent} bằng phiên bản mới nhất mà tài khoản có của mô hình bên cạnh.",
      "column.choice": "Mô hình Grok",
    },
    "zh-CN": {
      explanation: "为 {codex} 定义且指定以下模型（不限版本）的子智能体，在 {agent} 中使用对应模型里账户可用的最新版本。",
      "column.choice": "Grok 模型",
    },
    "zh-TW": {
      explanation: "為 {codex} 定義且指定以下模型（不限版本）的子代理程式，在 {agent} 中使用對應模型裡帳號可用的最新版本。",
      "column.choice": "Grok 模型",
    },
  },
});
