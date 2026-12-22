// The copy of a provider's settings of the model a subagent defined for another agent runs on, one for each kind of that
// agent's models (`agent_model_<kind>`), and of the group that shows them as one mapping (`agent_models`, or an id for each
// other agent where a provider has several). Every provider
// with such settings words them alike: what differs is the other agent's name (`{source}`) and that of its model
// (`{model}`), brand names that are filled in here, so that every language words them once.

type Names = Readonly<Record<string, string>>;
type GroupWords = "heading" | "column.setting" | "restoreFailedTitle";
type SettingWords = "heading" | "saveFailedTitle" | "choice.parent";
type Language = keyof typeof WORDS;
/** What a provider words itself: its own models are not alike in kind. */
type OwnWords = "explanation" | "column.choice";

type AgentModelMessages<Provider extends string, Group extends string, Models extends Names, Choices extends Names> = Record<
  | `provider.${Provider}.setting.${Group}.${GroupWords | OwnWords}`
  | `provider.${Provider}.setting.agent_model_${keyof Models & string}.${SettingWords | `choice.${keyof Choices & string}` | "inGroup"}`,
  string
>;

/** The messages of the group `group` and its settings, by language: of `provider`, for the agents of `source` that name one of
 * its `models`, each of which runs on one of the provider's own `choices`; both by id, as brand names. */
export function agentModelMessages<const Provider extends string, const Group extends string, const Models extends Names, const Choices extends Names>(
  provider: Provider,
  { group: groupId, source, models, choices, own }: { group: Group; source: string; models: Models; choices: Choices; own: Readonly<Record<Language, Readonly<Record<OwnWords, string>>>> },
): Record<Language, AgentModelMessages<Provider, Group, Models, Choices>> {
  const prefix = `provider.${provider}.setting`;
  const choiceNames = Object.fromEntries(Object.entries(choices).map(([choice, name]) => [`choice.${choice}`, name]));
  return Object.fromEntries(Object.entries(WORDS).map(([language, { group, setting }]) => [language, Object.fromEntries([
    ...Object.entries({ ...group, ...own[language as Language] }).map(([name, text]) => [`${prefix}.${groupId}.${name}`, text.replaceAll("{source}", source)]),
    ...Object.entries(models).flatMap(([id, model]) => Object.entries({ ...setting, ...choiceNames, inGroup: "{model}" }).map(
      ([name, text]) => [`${prefix}.agent_model_${id}.${name}`, text.replaceAll("{model}", model)],
    )),
  ])])) as Record<Language, AgentModelMessages<Provider, Group, Models, Choices>>;
}

const WORDS = {
  ar: {
    group: {
      heading: "نماذج وكلاء {source} الفرعيين",
      "column.setting": "نموذج {source}",
      restoreFailedTitle: "تعذرت استعادة النماذج الافتراضية",
    },
    setting: {
      heading: "نموذج وكلاء {model} الفرعيين",
      saveFailedTitle: "تعذر حفظ نموذج وكلاء {model} الفرعيين",
      "choice.parent": "مثل الوكيل الذي يشغّله",
    },
  },
  de: {
    group: {
      heading: "Modelle für {source}-Subagenten",
      "column.setting": "{source}-Modell",
      restoreFailedTitle: "Standardmodelle konnten nicht wiederhergestellt werden",
    },
    setting: {
      heading: "Modell für {model}-Subagenten",
      saveFailedTitle: "Modell für {model}-Subagenten konnte nicht gesichert werden",
      "choice.parent": "Wie der startende Agent",
    },
  },
  en: {
    group: {
      heading: "Models for {source} subagents",
      "column.setting": "{source} model",
      restoreFailedTitle: "Could not restore the default models",
    },
    setting: {
      heading: "Model for {model} subagents",
      saveFailedTitle: "Could not save the model for {model} subagents",
      "choice.parent": "Same as the starting agent",
    },
  },
  es: {
    group: {
      heading: "Modelos para subagentes de {source}",
      "column.setting": "Modelo de {source}",
      restoreFailedTitle: "No se pudieron restaurar los modelos predeterminados",
    },
    setting: {
      heading: "Modelo para subagentes {model}",
      saveFailedTitle: "No se pudo guardar el modelo para subagentes {model}",
      "choice.parent": "Igual que el agente que lo inicia",
    },
  },
  fr: {
    group: {
      heading: "Modèles des sous-agents {source}",
      "column.setting": "Modèle {source}",
      restoreFailedTitle: "Impossible de rétablir les modèles par défaut",
    },
    setting: {
      heading: "Modèle des sous-agents {model}",
      saveFailedTitle: "Impossible d’enregistrer le modèle des sous-agents {model}",
      "choice.parent": "Comme l’agent qui le lance",
    },
  },
  hi: {
    group: {
      heading: "{source} सबएजेंट के मॉडल",
      "column.setting": "{source} मॉडल",
      restoreFailedTitle: "डिफ़ॉल्ट मॉडल बहाल नहीं हो सके",
    },
    setting: {
      heading: "{model} सबएजेंट का मॉडल",
      saveFailedTitle: "{model} सबएजेंट का मॉडल सेव नहीं हो सका",
      "choice.parent": "शुरू करने वाले एजेंट जैसा",
    },
  },
  id: {
    group: {
      heading: "Model untuk subagen {source}",
      "column.setting": "Model {source}",
      restoreFailedTitle: "Tidak dapat memulihkan model default",
    },
    setting: {
      heading: "Model untuk subagen {model}",
      saveFailedTitle: "Tidak dapat menyimpan model untuk subagen {model}",
      "choice.parent": "Sama dengan agen yang memulai",
    },
  },
  it: {
    group: {
      heading: "Modelli per i subagenti di {source}",
      "column.setting": "Modello di {source}",
      restoreFailedTitle: "Impossibile ripristinare i modelli predefiniti",
    },
    setting: {
      heading: "Modello per i subagenti {model}",
      saveFailedTitle: "Impossibile salvare il modello per i subagenti {model}",
      "choice.parent": "Come l’agente che lo avvia",
    },
  },
  ja: {
    group: {
      heading: "{source} サブエージェントのモデル",
      "column.setting": "{source} のモデル",
      restoreFailedTitle: "デフォルトのモデルに戻せませんでした",
    },
    setting: {
      heading: "{model} サブエージェントのモデル",
      saveFailedTitle: "{model} サブエージェントのモデルを保存できませんでした",
      "choice.parent": "起動元のエージェントと同じ",
    },
  },
  ko: {
    group: {
      heading: "{source} 하위 에이전트의 모델",
      "column.setting": "{source} 모델",
      restoreFailedTitle: "기본 모델을 복원하지 못했습니다",
    },
    setting: {
      heading: "{model} 하위 에이전트의 모델",
      saveFailedTitle: "{model} 하위 에이전트의 모델을 저장하지 못했습니다",
      "choice.parent": "시작한 에이전트와 동일",
    },
  },
  pt: {
    group: {
      heading: "Modelos para subagentes do {source}",
      "column.setting": "Modelo do {source}",
      restoreFailedTitle: "Não foi possível restaurar os modelos padrão",
    },
    setting: {
      heading: "Modelo para subagentes {model}",
      saveFailedTitle: "Não foi possível salvar o modelo para subagentes {model}",
      "choice.parent": "Igual ao agente que o inicia",
    },
  },
  ru: {
    group: {
      heading: "Модели для субагентов {source}",
      "column.setting": "Модель {source}",
      restoreFailedTitle: "Не удалось восстановить модели по умолчанию",
    },
    setting: {
      heading: "Модель для субагентов {model}",
      saveFailedTitle: "Не удалось сохранить модель для субагентов {model}",
      "choice.parent": "Как у запускающего агента",
    },
  },
  th: {
    group: {
      heading: "โมเดลสำหรับเอเจนต์ย่อยของ {source}",
      "column.setting": "โมเดล {source}",
      restoreFailedTitle: "คืนค่าโมเดลเริ่มต้นไม่ได้",
    },
    setting: {
      heading: "โมเดลสำหรับเอเจนต์ย่อย {model}",
      saveFailedTitle: "บันทึกโมเดลสำหรับเอเจนต์ย่อย {model} ไม่ได้",
      "choice.parent": "เหมือนเอเจนต์ที่เริ่ม",
    },
  },
  tr: {
    group: {
      heading: "{source} alt ajanlarının modelleri",
      "column.setting": "{source} modeli",
      restoreFailedTitle: "Saptanmış modeller geri yüklenemedi",
    },
    setting: {
      heading: "{model} alt ajanlarının modeli",
      saveFailedTitle: "{model} alt ajanlarının modeli kaydedilemedi",
      "choice.parent": "Başlatan ajanla aynı",
    },
  },
  vi: {
    group: {
      heading: "Mô hình cho tác tử con của {source}",
      "column.setting": "Mô hình {source}",
      restoreFailedTitle: "Không khôi phục được các mô hình mặc định",
    },
    setting: {
      heading: "Mô hình cho tác tử con {model}",
      saveFailedTitle: "Không lưu được mô hình cho tác tử con {model}",
      "choice.parent": "Giống tác tử khởi chạy",
    },
  },
  "zh-CN": {
    group: {
      heading: "{source} 子智能体的模型",
      "column.setting": "{source} 模型",
      restoreFailedTitle: "无法恢复默认模型",
    },
    setting: {
      heading: "{model} 子智能体的模型",
      saveFailedTitle: "无法保存 {model} 子智能体的模型",
      "choice.parent": "与启动它的智能体相同",
    },
  },
  "zh-TW": {
    group: {
      heading: "{source} 子代理程式的模型",
      "column.setting": "{source} 模型",
      restoreFailedTitle: "無法回復預設模型",
    },
    setting: {
      heading: "{model} 子代理程式的模型",
      saveFailedTitle: "無法儲存 {model} 子代理程式的模型",
      "choice.parent": "與啟動它的代理程式相同",
    },
  },
} as const satisfies Readonly<Record<string, { readonly group: Readonly<Record<GroupWords, string>>; readonly setting: Readonly<Record<SettingWords, string>> }>>;
