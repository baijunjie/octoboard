import { agentModelMessages } from "./agentModelCopy";

const MODELS = { haiku: "Haiku", sonnet: "Sonnet", opus: "Opus", fable: "Fable" } as const;

/** OpenCode's four settings of the model family a subagent defined for Claude Code runs on, one for each tier of Claude's
 * models, as one group on the row of Claude compatibility, for `ProviderPresentation.settingGroups`. The families are
 * those of the model providers the user signs in to, named by the ids OpenCode gives them, so they need no words here. */
export const OPENCODE_AGENT_MODEL_GROUP = {
  agent_models: { on: "claude_compatibility", settings: ["agent_model_haiku", "agent_model_sonnet", "agent_model_opus", "agent_model_fable"] },
} as const;

/** The choices the group's `explanation` names, for `ProviderPresentation.settingChoiceReferences`: one the four settings
 * share. */
export const OPENCODE_AGENT_MODEL_CHOICES = {
  agent_models: { sameFamily: { setting: "agent_model_haiku", choice: "same_family" } },
} as const;

/** The choice that stands for the Claude family asked for, by language. */
const SAME_FAMILY = {
  ar: "عائلة Claude نفسها",
  de: "Gleiche Claude-Familie",
  en: "Same Claude family",
  es: "La misma familia de Claude",
  fr: "Même famille Claude",
  hi: "वही Claude परिवार",
  id: "Keluarga Claude yang sama",
  it: "Stessa famiglia Claude",
  ja: "同じ Claude 系列",
  ko: "같은 Claude 계열",
  pt: "Mesma família do Claude",
  ru: "То же семейство Claude",
  th: "ตระกูล Claude เดียวกัน",
  tr: "Aynı Claude ailesi",
  vi: "Cùng dòng Claude",
  "zh-CN": "相同的 Claude 系列",
  "zh-TW": "相同的 Claude 系列",
} as const;

const common = agentModelMessages("opencode", {
  group: "agent_models",
  source: "Claude",
  models: MODELS,
  choices: {},
  own: {
    ar: {
      explanation: "الوكيل الفرعي المعرَّف لـ {claude} الذي يطلب أحد هذه النماذج يعمل في {agent} بأحدث نموذج يوفره الحساب من العائلة المقابلة له. يستخدم خيار {sameFamily} مزوّد نماذج الوكيل الذي يشغّله، أو نموذج ذلك الوكيل إذا لم يوفر المزوّد هذه العائلة.",
      "column.choice": "عائلة النماذج",
    },
    de: {
      explanation: "Ein für {claude} definierter Subagent, der eines dieser Modelle verlangt, läuft in {agent} mit dem neuesten Modell der zugeordneten Familie, das das Konto anbietet. {sameFamily} nutzt den Modellanbieter des startenden Agenten oder, wenn dieser die Familie nicht anbietet, das Modell dieses Agenten.",
      "column.choice": "Modellfamilie",
    },
    en: {
      explanation: "A subagent defined for {claude} that asks for one of these models runs in {agent} on the newest model the account offers of the family beside it. {sameFamily} uses the model provider of the starting agent, or that agent's own model if the provider does not offer the family.",
      "column.choice": "Model family",
    },
    es: {
      explanation: "Un subagente definido para {claude} que pide uno de estos modelos usa en {agent} el modelo más reciente que ofrece la cuenta de la familia correspondiente. {sameFamily} usa el proveedor de modelos del agente que lo inicia, o el modelo de ese agente si el proveedor no ofrece la familia.",
      "column.choice": "Familia de modelos",
    },
    fr: {
      explanation: "Un sous-agent défini pour {claude} qui demande l’un de ces modèles utilise dans {agent} le modèle le plus récent que propose le compte dans la famille associée. {sameFamily} utilise le fournisseur de modèles de l’agent qui le lance, ou le modèle de cet agent si le fournisseur ne propose pas la famille.",
      "column.choice": "Famille de modèles",
    },
    hi: {
      explanation: "{claude} के लिए बनाया गया जो सबएजेंट इनमें से कोई मॉडल माँगता है, वह {agent} में सामने वाले परिवार के उस सबसे नए मॉडल पर चलता है जो अकाउंट में उपलब्ध है। {sameFamily} चुनने पर शुरू करने वाले एजेंट का मॉडल प्रोवाइडर इस्तेमाल होता है, या प्रोवाइडर में वह परिवार न होने पर उस एजेंट का मॉडल।",
      "column.choice": "मॉडल परिवार",
    },
    id: {
      explanation: "Subagen yang dibuat untuk {claude} dan meminta salah satu model ini berjalan di {agent} dengan model terbaru yang ditawarkan akun dari keluarga di sebelahnya. {sameFamily} memakai penyedia model agen yang memulainya, atau model agen itu jika penyedia tidak menawarkan keluarga tersebut.",
      "column.choice": "Keluarga model",
    },
    it: {
      explanation: "Un subagente definito per {claude} che richiede uno di questi modelli usa in {agent} il modello più recente offerto dall’account nella famiglia corrispondente. {sameFamily} usa il provider di modelli dell’agente che lo avvia, oppure il modello di quell’agente se il provider non offre la famiglia.",
      "column.choice": "Famiglia di modelli",
    },
    ja: {
      explanation: "{claude} 用に定義され、これらのモデルを指定しているサブエージェントは、{agent} では対応する系列のうちアカウントで使える最新のモデルで動作します。{sameFamily} では、起動元のエージェントのモデルプロバイダーを使い、プロバイダーにその系列がない場合は起動元のモデルを使います。",
      "column.choice": "モデル系列",
    },
    ko: {
      explanation: "{claude}용으로 정의되어 이 모델 중 하나를 요청하는 하위 에이전트는 {agent}에서 옆에 지정된 계열 중 계정에서 제공하는 최신 모델로 실행됩니다. {sameFamily}은(는) 시작한 에이전트의 모델 제공업체를 사용하며, 제공업체에 해당 계열이 없으면 그 에이전트의 모델을 사용합니다.",
      "column.choice": "모델 계열",
    },
    pt: {
      explanation: "Um subagente definido para {claude} que pede um destes modelos usa no {agent} o modelo mais recente que a conta oferece da família ao lado. {sameFamily} usa o provedor de modelos do agente que o inicia, ou o modelo desse agente se o provedor não oferecer a família.",
      "column.choice": "Família de modelos",
    },
    ru: {
      explanation: "Субагент, созданный для {claude} и запрашивающий одну из этих моделей, работает в {agent} на самой новой доступной учётной записи модели указанного рядом семейства. Вариант {sameFamily} использует поставщика моделей запускающего агента или модель этого агента, если у поставщика нет такого семейства.",
      "column.choice": "Семейство моделей",
    },
    th: {
      explanation: "เอเจนต์ย่อยที่กำหนดไว้สำหรับ {claude} และระบุโมเดลเหล่านี้ จะทำงานใน {agent} ด้วยโมเดลล่าสุดที่บัญชีมีให้ในตระกูลที่จับคู่ไว้ {sameFamily} จะใช้ผู้ให้บริการโมเดลของเอเจนต์ที่เริ่มทำงาน หรือใช้โมเดลของเอเจนต์นั้นหากผู้ให้บริการไม่มีตระกูลดังกล่าว",
      "column.choice": "ตระกูลโมเดล",
    },
    tr: {
      explanation: "{claude} için tanımlanan ve bu modellerden birini isteyen bir alt ajan, {agent} içinde hesabın yanındaki aileden sunduğu en yeni modelle çalışır. {sameFamily}, başlatan ajanın model sağlayıcısını; sağlayıcı bu aileyi sunmuyorsa o ajanın modelini kullanır.",
      "column.choice": "Model ailesi",
    },
    vi: {
      explanation: "Tác tử con được định nghĩa cho {claude} và yêu cầu một trong các mô hình này sẽ chạy trong {agent} bằng mô hình mới nhất mà tài khoản có thuộc dòng bên cạnh. {sameFamily} dùng nhà cung cấp mô hình của tác tử khởi chạy, hoặc mô hình của tác tử đó nếu nhà cung cấp không có dòng này.",
      "column.choice": "Dòng mô hình",
    },
    "zh-CN": {
      explanation: "为 {claude} 定义且指定以下模型的子智能体，在 {agent} 中使用对应系列里账户可用的最新模型。选择 {sameFamily} 时，使用启动它的智能体所用的模型提供方；该提供方没有此系列时，使用启动它的智能体的模型。",
      "column.choice": "模型系列",
    },
    "zh-TW": {
      explanation: "為 {claude} 定義且指定以下模型的子代理程式，在 {agent} 中使用對應系列裡帳號可用的最新模型。選擇 {sameFamily} 時，使用啟動它的代理程式所用的模型供應商；此供應商沒有這個系列時，使用啟動它的代理程式的模型。",
      "column.choice": "模型系列",
    },
  },
});

type SameFamily = Record<`provider.opencode.setting.agent_model_${keyof typeof MODELS}.choice.same_family`, string>;

/** The messages of the group and the four settings, by language. */
export const opencodeAgentModelMessages = Object.fromEntries(Object.entries(SAME_FAMILY).map(([language, text]) => [language, {
  ...common[language as keyof typeof SAME_FAMILY],
  ...Object.fromEntries(Object.keys(MODELS).map((id) => [`provider.opencode.setting.agent_model_${id}.choice.same_family`, text])),
}])) as { [Language in keyof typeof common]: (typeof common)[Language] & SameFamily };
