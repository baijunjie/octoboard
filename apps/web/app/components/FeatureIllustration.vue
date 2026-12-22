<script setup lang="ts">
import type { featureGroups } from "../../seo/page-outline";

type Feature = (typeof featureGroups)[number]["features"][number];
defineProps<{ feature: Feature }>();
const appViews = new Set<Feature>([
  "managedAccounts", "usageMonitor", "sharedMemory", "sessionIntervention",
  "messageComposer", "scheduledTasks", "processMonitoring", "reviewChanges",
]);
</script>

<template>
  <div class="feature-illustration" aria-hidden="true" dir="ltr">
    <FeatureAppView v-if="appViews.has(feature)" :feature="feature" />
    <FeatureDiagram v-else :feature="feature" />
  </div>
</template>

<style scoped>
.feature-illustration {
  position: relative;
  display: grid;
  place-items: center;
  isolation: isolate;
  overflow: hidden;
  aspect-ratio: 3 / 2;
  user-select: none;
  background:
    radial-gradient(ellipse at 25% -35%, #69708050, transparent 75%),
    radial-gradient(ellipse at 100% 120%, #69312840, transparent 66%),
    #141518;
  border-bottom: 1px solid #ffffff0c;
}
.feature-illustration::before {
  content: "";
  position: absolute;
  inset: 0;
  z-index: -1;
  background: radial-gradient(#ffffff26 .75px, transparent 1px) center / 14px 14px;
  mask-image: linear-gradient(120deg, black, #0002 55%, black);
}
.feature-illustration .feature-app-view { width: 92%; height: 92%; max-width: 416px; }
</style>
