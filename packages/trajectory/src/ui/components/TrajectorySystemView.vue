<script setup lang="ts">
import { computed, ref } from 'vue'
import type { MessageKey } from '../i18n.ts'
import type { TrajectorySystemSection } from '../../types.ts'
import { parseSystemSections } from '../system-sections.ts'
import TrajectoryMarkdown from './TrajectoryMarkdown.vue'

const props = defineProps<{
  sections?: readonly TrajectorySystemSection[]
  raw?: unknown
  t: (key: MessageKey, values?: Readonly<Record<string, string | number>>) => string
}>()

const parsed = computed(() => parseSystemSections(props.sections, props.raw))
const collapsed = ref<Set<number>>(new Set())

function toggle(index: number) {
  const next = new Set(collapsed.value)
  if (next.has(index)) next.delete(index)
  else next.add(index)
  collapsed.value = next
}
</script>

<template>
  <div v-if="parsed.length > 0" class="tui-system-sections">
    <section
      v-for="(section, index) in parsed"
      :key="`${section.id ?? 'sys'}:${index}`"
      class="tui-system-section"
      :class="{ 'is-collapsed': collapsed.has(index) }"
    >
      <header class="tui-system-section__header">
        <button
          type="button"
          class="tui-system-section__toggle"
          :aria-expanded="!collapsed.has(index)"
          @click="toggle(index)"
        >
          <span
            class="i-codicon-chevron-down tui-system-section__chevron"
            :class="{ 'is-collapsed': collapsed.has(index) }"
            aria-hidden="true"
          />
          <span class="tui-system-section__title">{{ section.title }}</span>
          <span v-if="section.id" class="tui-system-section__id">{{ section.id }}</span>
          <span
            v-if="section.action"
            class="tui-system-section__badge"
            :class="`is-${section.action}`"
          >{{ section.action }}</span>
        </button>
      </header>

      <div v-if="!collapsed.has(index)" class="tui-system-section__body">
        <p v-if="section.kind === 'empty'" class="tui-no-payload">
          (section removed)
        </p>

        <div v-else-if="section.kind === 'cwd'" class="tui-system-cwd">
          <code>{{ section.cwd }}</code>
        </div>

        <div v-else-if="section.kind === 'skills'" class="tui-system-skills">
          <TrajectoryMarkdown
            v-if="section.skillsIntro"
            :value="section.skillsIntro"
            :preview="false"
            :t="t"
          />
          <ul class="tui-skill-list">
            <li v-for="skill in section.skills" :key="skill.name" class="tui-skill-item">
              <div class="tui-skill-item__head">
                <strong class="tui-skill-item__name">{{ skill.name }}</strong>
                <span v-if="skill.location" class="tui-skill-item__path" :title="skill.location">
                  {{ skill.location }}
                </span>
              </div>
              <p v-if="skill.description" class="tui-skill-item__desc">
                {{ skill.description }}
              </p>
            </li>
          </ul>
        </div>

        <div v-else-if="section.kind === 'project_context'" class="tui-system-project">
          <p v-if="section.projectIntro" class="tui-system-project__intro">
            {{ section.projectIntro }}
          </p>
          <div
            v-for="item in section.projectInstructions"
            :key="item.path"
            class="tui-project-instruction"
          >
            <div class="tui-project-instruction__path">
              <code>{{ item.path }}</code>
            </div>
            <TrajectoryMarkdown :value="item.content" :preview="false" :t="t" />
          </div>
        </div>

        <TrajectoryMarkdown
          v-else-if="section.markdown"
          :value="section.markdown"
          :preview="false"
          :t="t"
        />
      </div>
    </section>
  </div>
  <p v-else class="tui-no-payload">{{ t('systemPromptMissing') }}</p>
</template>
