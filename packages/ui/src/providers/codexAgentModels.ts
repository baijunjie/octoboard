import { agentModelMessages } from "./agentModelCopy";

/** Codex's four settings of the model family a subagent defined for Claude Code runs on, one for each tier of Claude's
 * models, as one group on the row of Claude compatibility, for `ProviderPresentation.settingGroups`. */
export const CODEX_AGENT_MODEL_GROUP = {
  agent_models: { on: "claude_compatibility", settings: ["agent_model_haiku", "agent_model_sonnet", "agent_model_opus", "agent_model_fable"] },
} as const;

/** The messages of the group and the four settings, by language. */
export const codexAgentModelMessages = agentModelMessages("codex", {
  group: "agent_models",
  source: "Claude",
  models: { haiku: "Haiku", sonnet: "Sonnet", opus: "Opus", fable: "Fable" },
  choices: { luna: "Luna", terra: "Terra", sol: "Sol", astra: "Astra" },
  own: {
    ar: {
      explanation: "الوكيل الفرعي المعرَّف لـ {claude}، ومنه ما تتضمنه الإضافات، الذي يطلب أحد هذه النماذج يعمل في {agent} بأحدث نموذج يوفره الحساب من العائلة المقابلة له.",
      "column.choice": "عائلة نماذج Codex",
    },
    de: {
      explanation: "Ein für {claude} definierter Subagent, auch aus einem Plugin, der eines dieser Modelle verlangt, läuft in {agent} mit dem neuesten Modell der zugeordneten Familie, das das Konto anbietet.",
      "column.choice": "Codex-Modellfamilie",
    },
    en: {
      explanation: "A subagent defined for {claude}, a plugin's included, that asks for one of these models runs in {agent} on the newest model the account offers of the family beside it.",
      "column.choice": "Codex model family",
    },
    es: {
      explanation: "Un subagente definido para {claude}, incluidos los de los plugins, que pide uno de estos modelos usa en {agent} el modelo más reciente que ofrece la cuenta de la familia correspondiente.",
      "column.choice": "Familia de modelos de Codex",
    },
    fr: {
      explanation: "Un sous-agent défini pour {claude}, y compris dans un plugin, qui demande l’un de ces modèles utilise dans {agent} le modèle le plus récent que propose le compte dans la famille associée.",
      "column.choice": "Famille de modèles Codex",
    },
    hi: {
      explanation: "{claude} के लिए बनाया गया (प्लगइन का भी) जो सबएजेंट इनमें से कोई मॉडल माँगता है, वह {agent} में सामने वाले परिवार के उस सबसे नए मॉडल पर चलता है जो अकाउंट में उपलब्ध है।",
      "column.choice": "Codex मॉडल परिवार",
    },
    id: {
      explanation: "Subagen yang dibuat untuk {claude}, termasuk dari plugin, dan meminta salah satu model ini berjalan di {agent} dengan model terbaru yang ditawarkan akun dari keluarga di sebelahnya.",
      "column.choice": "Keluarga model Codex",
    },
    it: {
      explanation: "Un subagente definito per {claude}, anche in un plugin, che richiede uno di questi modelli usa in {agent} il modello più recente offerto dall’account nella famiglia corrispondente.",
      "column.choice": "Famiglia di modelli di Codex",
    },
    ja: {
      explanation: "{claude} 用に定義され（プラグインのものを含む）、これらのモデルを指定しているサブエージェントは、{agent} では対応する系列のうちアカウントで使える最新のモデルで動作します。",
      "column.choice": "Codex のモデル系列",
    },
    ko: {
      explanation: "{claude}용으로 정의되어(플러그인 포함) 이 모델 중 하나를 요청하는 하위 에이전트는 {agent}에서 옆에 지정된 계열 중 계정에서 제공하는 최신 모델로 실행됩니다.",
      "column.choice": "Codex 모델 계열",
    },
    pt: {
      explanation: "Um subagente definido para {claude}, inclusive em um plugin, que pede um destes modelos usa no {agent} o modelo mais recente que a conta oferece da família ao lado.",
      "column.choice": "Família de modelos do Codex",
    },
    ru: {
      explanation: "Субагент, созданный для {claude} (в том числе из плагина) и запрашивающий одну из этих моделей, работает в {agent} на самой новой доступной учётной записи модели указанного рядом семейства.",
      "column.choice": "Семейство моделей Codex",
    },
    th: {
      explanation: "เอเจนต์ย่อยที่กำหนดไว้สำหรับ {claude} รวมถึงของปลั๊กอิน และระบุโมเดลเหล่านี้ จะทำงานใน {agent} ด้วยโมเดลล่าสุดที่บัญชีมีให้ในตระกูลที่จับคู่ไว้",
      "column.choice": "ตระกูลโมเดล Codex",
    },
    tr: {
      explanation: "{claude} için tanımlanan (eklentilerdekiler dahil) ve bu modellerden birini isteyen bir alt ajan, {agent} içinde hesabın yanındaki aileden sunduğu en yeni modelle çalışır.",
      "column.choice": "Codex model ailesi",
    },
    vi: {
      explanation: "Tác tử con được định nghĩa cho {claude}, kể cả trong plugin, và yêu cầu một trong các mô hình này sẽ chạy trong {agent} bằng mô hình mới nhất mà tài khoản có thuộc dòng bên cạnh.",
      "column.choice": "Dòng mô hình Codex",
    },
    "zh-CN": {
      explanation: "为 {claude} 定义且指定以下模型的子智能体（包括插件中的），在 {agent} 中使用对应系列里账户可用的最新模型。",
      "column.choice": "Codex 模型系列",
    },
    "zh-TW": {
      explanation: "為 {claude} 定義且指定以下模型的子代理程式（包括外掛中的），在 {agent} 中使用對應系列裡帳號可用的最新模型。",
      "column.choice": "Codex 模型系列",
    },
  },
});
