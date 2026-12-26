<script setup lang="ts">
import type { featureGroups } from "../../seo/page-outline";

type Feature = (typeof featureGroups)[number]["features"][number];
defineProps<{ feature: Feature }>();
const agents = ["claude", "codex", "grok"] as const;
const projects = ["web/", "api/", "app/"];
const accent = ["#fa917a", "#82c4ff", "#72ddba"];
const id = useId();
</script>

<template>
  <svg viewBox="0 0 360 240" fill="none" stroke-linecap="round" stroke-linejoin="round" focusable="false">
    <defs>
      <linearGradient :id="id" x2="0.35" y2="1">
        <stop stop-color="#32353e" /><stop offset="1" stop-color="#191a20" />
      </linearGradient>
      <g :id="id+'-sheet'">
        <rect width="248" height="166" rx="13" :fill="'url(#'+id+')'" stroke="#ffffff30" />
        <path d="M0 32H248" stroke="#ffffff14" />
        <circle v-for="x in [16,26,36]" :key="x" :cx="x" cy="16" r="2.6" fill="#797e8c" />
      </g>
      <g :id="id+'-tick'" stroke="#72ddba" stroke-width="2">
        <circle r="10" fill="#1e3936" /><path d="m-4 0 3 3 5-6" />
      </g>
    </defs>

    <g v-if="feature === 'crossProjectWork' || feature === 'workspaceExtensions' || feature === 'sharedConfiguration'">
      <g v-for="(agent,i) in agents" :key="agent" :transform="'translate(0 '+(i*62)+')'">
        <path :d="'M128 '+(120-i*62)+' C174 '+(120-i*62)+' 164 58 212 58'" :stroke="accent[i]" stroke-width="1.6" />
        <circle cx="210" cy="58" r="3" :fill="accent[i]" />
        <rect x="216" y="36" width="111" height="44" rx="10" class="plate" />
        <foreignObject x="229" y="47" width="24" height="24">
          <AgentMark :agent="feature==='sharedConfiguration' ? 'codex' : agent" />
        </foreignObject>
        <text x="264" y="63">{{ feature === 'crossProjectWork' ? projects[i] : feature === 'sharedConfiguration' ? ['@A','@B','@C'][i] : ['CLI 1','CLI 2','CLI 3'][i] }}</text>
      </g>
      <rect x="30" y="81" width="98" height="78" rx="15" class="plate" />
      <g v-if="feature === 'crossProjectWork'">
        <foreignObject x="68" y="96" width="24" height="24"><AgentMark agent="codex" /></foreignObject>
        <text x="79" y="142" text-anchor="middle">~/</text>
      </g>
      <g v-else text-anchor="middle"><text x="79" y="115" class="hot">MCP</text><text x="79" y="137">Skills</text></g>
    </g>

    <g v-else-if="feature === 'parallel'">
      <path d="M30 120H330" class="wire" />
      <g v-for="(branch,i) in ['feat/web','feat/api']" :key="branch" :transform="'translate(0 '+(i?62:-62)+')'">
        <path :d="'M62 '+(i?58:182)+' C98 '+(i?58:182)+' 77 120 116 120 H248 Q272 120 282 '+(i?58:182)" :stroke="accent[i]" stroke-width="2" />
        <rect x="110" y="102" width="140" height="36" rx="9" class="plate" />
        <text x="180" y="125" text-anchor="middle" :style="{fill:accent[i]}">{{ branch }}</text>
      </g>
      <circle v-for="x in [62,282]" :key="x" :cx="x" cy="120" r="6" fill="#151519" stroke="#ced3e0" stroke-width="2" />
      <rect x="146" y="106" width="68" height="28" rx="7" fill="#151519" />
      <text x="180" y="125" text-anchor="middle">main</text>
    </g>

    <g v-else-if="feature === 'questions' || feature === 'reports' || feature === 'nativeProjectSessions'" transform="translate(56 37)">
      <use :href="'#'+id+'-sheet'" />
      <g v-if="feature === 'questions'">
        <text x="214" y="21" text-anchor="middle">1/2</text>
        <text x="22" y="58">−20% + −10%  ?</text>
        <rect x="14" y="73" width="220" height="32" rx="7" fill="#253d50" stroke="#82c4ff" />
        <circle cx="32" cy="89" r="6" stroke="#82c4ff" stroke-width="2" /><circle cx="32" cy="89" r="3" fill="#82c4ff" />
        <circle cx="32" cy="123" r="6" stroke="#9da6b6" />
        <text x="52" y="94">−20%</text><text x="52" y="128">−20% + −10%</text>
        <use :href="'#'+id+'-tick'" x="212" y="89" />
        <path d="M201 143h17m-6-6 6 6-6 6" stroke="#82c4ff" stroke-width="2" />
      </g>
      <g v-else-if="feature === 'reports'">
        <text x="18" y="66" class="large">48</text>
        <use :href="'#'+id+'-tick'" x="68" y="58" />
        <path d="M18 83h65m-65 16h45m-45 16h56" class="line" />
        <rect v-for="(h,i) in [23,49,36,64,57,87]" :key="i" :x="109+i*19" :y="136-h" width="12" :height="h" rx="3" :fill="i===5?'#72ddba':'#648293'" />
        <path d="M18 143h212" class="wire" />
      </g>
      <g v-else>
        <g v-for="(path,i) in projects" :key="path" :transform="'translate(18 '+(62+i*38)+')'">
          <text :style="{fill:accent[i]}">❯ {{ path }}</text>
          <text x="84" class="dim">{{ ['AGENTS.md','MCP','SKILL.md'][i] }}</text>
          <use :href="'#'+id+'-tick'" x="199" y="-5" />
        </g>
      </g>
    </g>

    <g v-else-if="feature === 'startUsageWindows' || feature === 'keepAwake'">
      <circle cx="180" cy="119" r="83" class="plate" />
      <path v-for="n in 48" :key="n" :transform="'rotate('+n*7.5+' 180 119)'" :d="n%4?'M180 48v3':'M180 48v8'" :stroke="n%4?'#ffffff38':'#ffffff82'" stroke-width="2" />
      <circle cx="180" cy="119" r="83" stroke="#f99275" stroke-width="3" stroke-dasharray="356 530" transform="rotate(-90 180 119)" />
      <g v-if="feature==='keepAwake'">
        <path d="M169 88a30 30 0 1 0 38 37 28 28 0 0 1-38-37Z" fill="#f9be88" />
        <path d="M192 87v16m-8-8h16m10 8v8m-4-4h8" stroke="#f9be88" stroke-width="2" />
      </g>
      <g v-else text-anchor="middle"><text x="180" y="117" class="large">05:00</text><text x="180" y="141" class="hot">↻</text></g>
      <use :href="'#'+id+'-tick'" x="246" y="174" />
    </g>

    <g v-else-if="feature === 'accountContinuity' || feature === 'quotaScheduling'" transform="translate(56 37)">
      <use :href="'#'+id+'-sheet'" />
      <g v-for="(value,i) in (feature==='accountContinuity'?[0,82]:[31,94,57])" :key="i" :transform="'translate(20 '+(60+i*39)+')'">
        <text>{{ ['@A','@B','@C'][i] }}</text>
        <path d="M36 -5h105" stroke="#ffffff17" stroke-width="7" />
        <path :d="'M36 -5h'+value" :stroke="i===1?'#72ddba':'#8492a6'" stroke-width="7" />
        <text x="156" :class="i===1?'good':'dim'">{{ value }}%</text>
        <use v-if="i===1" :href="'#'+id+'-tick'" x="205" y="-5" />
      </g>
      <path v-if="feature==='accountContinuity'" d="M2 56h-12q-10 0-10 10v20q0 10 10 10H4m-6-6 6 6-6 6" stroke="#72ddba" stroke-width="2" />
      <path v-if="feature==='accountContinuity'" d="M20 135h16m10 0h130m10 0h35" class="line" />
    </g>

    <g v-else>
      <g v-for="(x,i) in [27,223]" :key="x" :transform="'translate('+x+' 70)'">
        <rect width="110" height="100" rx="13" class="plate" />
        <foreignObject x="44" y="14" width="24" height="24">
          <AgentMark :agent="feature==='agentHandoff' && i ? 'claude' : 'codex'" />
        </foreignObject>
        <template v-if="feature==='freshSession'">
          <text x="55" y="62" text-anchor="middle">{{ i?'8%':'96%' }}</text>
          <path d="M20 78h70" stroke="#ffffff20" stroke-width="6" />
          <path :d="i?'M20 78h6':'M20 78h67'" :stroke="i?'#72ddba':'#fa917a'" stroke-width="6" />
        </template>
        <g v-else-if="feature==='openAgentApp'">
          <text v-if="!i" x="55" y="71" text-anchor="middle">$_ CLI</text>
          <g v-else><rect x="24" y="47" width="62" height="38" rx="4" stroke="#acb8c8" /><path d="M41 48v36M25 56h60" class="wire" /><path d="M50 65h26m-26 8h15" class="line" /></g>
        </g>
        <path v-else d="M23 55h62M23 67h40M23 79h52" class="line" />
      </g>
      <path d="M146 120h68m-8-8 8 8-8 8" stroke="#fa917a" stroke-width="2" />
    </g>
  </svg>
</template>

<style scoped>
svg { width: 100%; height: 100%; min-height: 0; font: 500 14px ui-monospace, monospace; }
text { fill: #ebedf4; }
.plate { fill: #23262e; stroke: #ffffff30; }
.wire { stroke: #798190; stroke-width: 1.5; }
.line { stroke: #8b94a8; stroke-width: 5; }
.dim { fill: #afb8c8; }
.large { font-size: 26px; }
.good { fill: #72ddba; }
.hot { fill: #fa917a; }
</style>
