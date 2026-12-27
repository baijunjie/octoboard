<script setup lang="ts">
import { githubPrivacyUrl, privacySections, privacyValues } from "../../seo/page-outline";
import { formatPrivacyDate } from "../../seo/privacy-date";
import { localeByCode } from "../../seo/site-seo";

const { t } = useSiteCopy();
const { locale } = useI18n();
const language = computed(() => localeByCode(locale.value).language);
const updatedDate = computed(() => formatPrivacyDate(language.value));
const values = computed(() => privacyValues(language.value));
const config = useRuntimeConfig();
const localePath = useLocalePath();
useSeoMeta({
  title: () => t("privacySeoTitle"),
  description: () => t("privacySeoDescription"),
  ogTitle: () => t("privacySeoTitle"),
  ogDescription: () => t("privacySeoDescription"),
});
</script>

<template>
  <main id="main-content" class="privacy-page wrap">
    <NuxtLink class="text-link privacy-back" :to="localePath('/')"
    ><span aria-hidden="true">←</span> {{ t("privacyBack") }}</NuxtLink
    >
    <header class="page-heading">
      <p class="eyebrow">{{ t("privacyEyebrow") }}</p>
      <h1>{{ t("privacyTitle") }}</h1>
      <p class="page-intro">{{ t("privacyIntro") }}</p>
      <p class="privacy-updated">{{ t("privacyUpdated", { date: updatedDate }) }}</p>
    </header>
    <div class="privacy-sections">
      <section
        v-for="(section, index) in privacySections"
        :key="section"
        class="privacy-section"
      >
        <span class="privacy-number">{{ String(index + 1).padStart(2, "0") }}</span>
        <div>
          <h2>{{ t(`privacy${section}Title`) }}</h2>
          <p class="preserve-lines">
            {{ t(section === "Website" ? "privacyWebsiteConsentBody" : `privacy${section}Body`, values) }}
          </p>
          <a
            v-if="section === 'Website'"
            class="text-link"
            :href="githubPrivacyUrl"
          >{{ t("privacyGithubLink") }} ↗</a
          ><a
            v-if="section === 'Contact'"
            class="text-link"
            :href="`mailto:${config.public.contactEmail}`"
          >{{ config.public.contactEmail }} ↗</a
          >
        </div>
      </section>
    </div>
  </main>
</template>
