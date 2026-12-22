import { agentModelMessages } from "./agentModelCopy";

/** Claude Code's four settings of the model a subagent defined for Codex runs on, one for each family of Codex's models,
 * as one group on the row of Codex compatibility, for `ProviderPresentation.settingGroups`. */
export const CLAUDE_AGENT_MODEL_GROUP = {
  agent_models: { on: "codex_compatibility", settings: ["agent_model_luna", "agent_model_terra", "agent_model_sol", "agent_model_astra"] },
} as const;

/** The messages of the group and the four settings, by language. */
export const claudeAgentModelMessages = agentModelMessages("claude", {
  group: "agent_models",
  source: "Codex",
  models: { luna: "Luna", terra: "Terra", sol: "Sol", astra: "Astra" },
  choices: { haiku: "Haiku", sonnet: "Sonnet", opus: "Opus", fable: "Fable" },
  own: {
    ar: {
      explanation: "الوكيل الفرعي المعرَّف لـ {codex} الذي يطلب أحد هذه النماذج، أيًا كان إصداره، يعمل في {agent} بأحدث إصدار من النموذج المقابل له.",
      "column.choice": "نموذج Claude",
    },
    de: {
      explanation: "Ein für {codex} definierter Subagent, der eines dieser Modelle in beliebiger Version verlangt, läuft in {agent} mit der neuesten Version des zugeordneten Modells.",
      "column.choice": "Claude-Modell",
    },
    en: {
      explanation: "A subagent defined for {codex} that asks for one of these models, whatever its version, runs in {agent} on the newest version of the model beside it.",
      "column.choice": "Claude model",
    },
    es: {
      explanation: "Un subagente definido para {codex} que pide uno de estos modelos, sea cual sea su versión, usa en {agent} la versión más reciente del modelo correspondiente.",
      "column.choice": "Modelo de Claude",
    },
    fr: {
      explanation: "Un sous-agent défini pour {codex} qui demande l’un de ces modèles, quelle que soit sa version, utilise dans {agent} la version la plus récente du modèle associé.",
      "column.choice": "Modèle Claude",
    },
    hi: {
      explanation: "{codex} के लिए बनाया गया जो सबएजेंट इनमें से कोई मॉडल माँगता है, चाहे उसका वर्शन कोई भी हो, वह {agent} में सामने वाले मॉडल के सबसे नए वर्शन पर चलता है।",
      "column.choice": "Claude मॉडल",
    },
    id: {
      explanation: "Subagen yang dibuat untuk {codex} dan meminta salah satu model ini, apa pun versinya, berjalan di {agent} dengan versi terbaru model di sebelahnya.",
      "column.choice": "Model Claude",
    },
    it: {
      explanation: "Un subagente definito per {codex} che richiede uno di questi modelli, in qualsiasi versione, usa in {agent} la versione più recente del modello corrispondente.",
      "column.choice": "Modello di Claude",
    },
    ja: {
      explanation: "{codex} 用に定義され、これらのモデルをバージョンを問わず指定しているサブエージェントは、{agent} では対応するモデルの最新バージョンで動作します。",
      "column.choice": "Claude のモデル",
    },
    ko: {
      explanation: "{codex}용으로 정의되어 이 모델 중 하나를 버전에 관계없이 요청하는 하위 에이전트는 {agent}에서 옆에 지정된 모델의 최신 버전으로 실행됩니다.",
      "column.choice": "Claude 모델",
    },
    pt: {
      explanation: "Um subagente definido para {codex} que pede um destes modelos, seja qual for a versão, usa no {agent} a versão mais recente do modelo ao lado.",
      "column.choice": "Modelo do Claude",
    },
    ru: {
      explanation: "Субагент, созданный для {codex} и запрашивающий одну из этих моделей любой версии, работает в {agent} на самой новой версии указанной рядом модели.",
      "column.choice": "Модель Claude",
    },
    th: {
      explanation: "เอเจนต์ย่อยที่กำหนดไว้สำหรับ {codex} และระบุโมเดลเหล่านี้ ไม่ว่าเวอร์ชันใด จะทำงานใน {agent} ด้วยเวอร์ชันล่าสุดของโมเดลที่จับคู่ไว้",
      "column.choice": "โมเดล Claude",
    },
    tr: {
      explanation: "{codex} için tanımlanan ve sürümü ne olursa olsun bu modellerden birini isteyen bir alt ajan, {agent} içinde yanındaki modelin en yeni sürümüyle çalışır.",
      "column.choice": "Claude modeli",
    },
    vi: {
      explanation: "Tác tử con được định nghĩa cho {codex} và yêu cầu một trong các mô hình này, bất kể phiên bản nào, sẽ chạy trong {agent} bằng phiên bản mới nhất của mô hình bên cạnh.",
      "column.choice": "Mô hình Claude",
    },
    "zh-CN": {
      explanation: "为 {codex} 定义且指定以下模型（不限版本）的子智能体，在 {agent} 中使用对应模型的最新版本。",
      "column.choice": "Claude 模型",
    },
    "zh-TW": {
      explanation: "為 {codex} 定義且指定以下模型（不限版本）的子代理程式，在 {agent} 中使用對應模型的最新版本。",
      "column.choice": "Claude 模型",
    },
  },
});
