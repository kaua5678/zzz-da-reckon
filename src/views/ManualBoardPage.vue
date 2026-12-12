<template>
  <div class="mb-page">
    <!-- ================= 图 ================= -->
    <n-card size="small" :bordered="true">
      <template #header>
        <span>人工记录板 · 队伍 DPS × 版本</span>
      </template>
      <template #header-extra>
        <span class="muted">
          横轴 = 版本节点；纵轴 = 队伍 DPS（值 ± 偏差）；线 = 同一主 C；
          点的版本 = 队伍里最新成员的 UP 版本
        </span>
      </template>

      <!-- 工具条：紧凑放在右上，左上不再堆主 C 图例（线多了会糊成一片） -->
      <div class="mb-tools">
        <div class="mb-tools-left">
          <n-button
            size="small"
            :type="killLineOn ? 'primary' : 'default'"
            :secondary="killLineOn"
            @click="killLineOn = !killLineOn"
          >
            斩杀线
          </n-button>
          <n-select
            v-model:value="mainFilter"
            :options="mainOptions"
            multiple
            clearable
            size="small"
            placeholder="全部主 C"
            style="width: 240px"
          />
          <n-checkbox v-model:checked="showDeviation">± 偏差</n-checkbox>
          <n-checkbox v-model:checked="showAvatars">头像</n-checkbox>
        </div>
        <div class="mb-tools-right">
          <span class="mb-source">{{ store.source === 'override' ? '本机覆盖数据' : '正式数据' }}{{ store.copyCount ? ` + ${store.copyCount} 轴副本` : '' }}</span>
          <span class="muted">{{ chart.plottedCount }} 点 · {{ allLines.length }} 条线</span>
        </div>
      </div>

      <!-- 斩杀线控制（点「斩杀线」按钮后才出现） -->
      <div v-if="killLineOn" class="mb-kill-bar">
        <span class="mb-kill-label">斩杀线</span>
        <n-input-number
          v-model:value="killLineOverride"
          :min="0"
          :show-button="false"
          size="small"
          placeholder="自动"
          style="width: 150px"
        />
        <span class="mb-kill-unit">DPS</span>
        <n-button size="tiny" quaternary :disabled="killLineOverride == null" @click="killLineOverride = null">恢复自动</n-button>
        <span class="muted">{{ killLineNote }}</span>
      </div>

      <div v-if="chart.plottedCount === 0 && chart.unknownVersion.length === 0" class="mb-empty">
        <p><b>还没有记录</b>：数据由 agent 写进 <code>src/data/manualBoardData.ts</code>，页面只读。</p>
        <p class="muted">
          一条记录需要的字段见 <code>composables/manualBoard.ts</code> 的 <code>BoardPoint</code>；
          版本可留空（按队伍里最新成员的 UP 版本自动定位）。
        </p>
      </div>

      <div v-else class="mb-chart-wrap">
        <svg :viewBox="'0 0 ' + MANUAL_BOARD_SVG_WIDTH + ' ' + svgHeight" class="mb-chart" role="img" aria-label="人工记录板：队伍 DPS 随版本变化">

          <!-- 选中点 = 一个「支配区域」的左上角：向右向下各一条虚线，右下淡填充。
               学的是常见排行榜/散点工具的做法（点一下就把「这队证明过的区域」摊开），
               而不是另开一个视角页。 -->
          <g v-if="selectedPlotted">
            <rect
              :x="selectedPlotted.x"
              :y="selectedPlotted.y"
              :width="chart.layout.padL + chart.layout.plotW - selectedPlotted.x"
              :height="chart.layout.padT + chart.layout.plotH - selectedPlotted.y"
              class="mb-cover-fill"
            />
            <line
              :x1="selectedPlotted.x" :x2="chart.layout.padL + chart.layout.plotW"
              :y1="selectedPlotted.y" :y2="selectedPlotted.y"
              class="mb-cover-line"
            />
            <line
              :x1="selectedPlotted.x" :x2="selectedPlotted.x"
              :y1="selectedPlotted.y" :y2="chart.layout.padT + chart.layout.plotH"
              class="mb-cover-line"
            />
            <!-- 标注放区域右下角（贴着竖虚线底端、右对齐）：放在左上角会被点和头像压住（实测） -->
            <text
              :x="chart.layout.padL + chart.layout.plotW - 6"
              :y="chart.layout.padT + chart.layout.plotH - 6"
              text-anchor="end"
              class="mb-cover-label"
            >更晚 / 更低 —— 已被这个点证明过</text>
          </g>

          <!-- 版本带：只标有样本的版本 -->
          <g v-for="b in chart.bands" :key="'band' + b.index">
            <rect :x="b.x0" :y="chart.layout.padT" :width="b.x1 - b.x0" :height="chart.layout.plotH" class="mb-band" />
            <text :x="(b.x0 + b.x1) / 2" :y="chart.layout.padT + 10" class="mb-band-label" text-anchor="middle">{{ b.label }}</text>
          </g>

          <!-- y 网格 + 刻度 -->
          <g v-for="t in chart.yTicks" :key="'gy' + t.v">
            <line :x1="chart.layout.padL" :x2="chart.layout.padL + chart.layout.plotW" :y1="t.y" :y2="t.y" class="grid-line" />
            <text :x="chart.layout.padL - 8" :y="t.y + 3" class="axis-label" text-anchor="end">{{ fmt(t.v, 0) }}</text>
          </g>

          <!-- x 轴刻度（版本节点） -->
          <g v-for="t in chart.xTicks" :key="'gx' + t.label">
            <line :x1="t.x" :x2="t.x" :y1="chart.layout.padT + chart.layout.plotH" :y2="chart.layout.padT + chart.layout.plotH + 4" class="mb-tick" />
            <text :x="t.x" :y="chart.layout.padT + chart.layout.plotH + 16" class="axis-label x-label" text-anchor="middle">{{ t.label }}</text>
          </g>

          <!-- 斩杀线：值在纵轴范围内画实线，否则在上下边缘画提示条 -->
          <template v-if="chart.killLine">
            <template v-if="chart.killLine.y != null">
              <line
                :x1="chart.layout.padL"
                :x2="chart.layout.padL + chart.layout.plotW"
                :y1="chart.killLine.y"
                :y2="chart.killLine.y"
                class="mb-kill-line"
              />
              <text :x="chart.layout.padL + 4" :y="chart.killLine.y - 5" class="mb-kill-text">
                斩杀线 {{ fmt(chart.killLine.value, 0) }} DPS
              </text>
            </template>
            <template v-else>
              <text :x="chart.layout.padL + 4" :y="chart.layout.padT + 12" class="mb-kill-text">
                斩杀线 {{ fmt(chart.killLine.value, 0) }} 在画面{{ chart.killLine.value > chart.axis.max ? '之上' : '之下' }}
              </text>
            </template>
          </template>

          <!-- 线 + 点（颜色走 :style 内联：SVG 呈现属性会被类选择器压掉，见 UI_THEME_GUIDE §4） -->
          <g v-for="line in chart.lines" :key="line.id">
            <polyline v-if="line.linePoints" :points="line.linePoints" fill="none" class="mb-line" :style="{ stroke: colorOfLine(line.id) }" />
            <g
              v-for="p in line.points"
              :key="p.point.id"
              class="mb-point"
              :data-point-id="p.point.id"
              :class="{ 'mb-covered': p.coveredById !== null, 'mb-killed': isAboveKillLine(p) }"
              @click="selectedId = p.point.id"
            >
              <!-- 偏差须 -->
              <template v-if="showDeviation && p.devLow != null && p.devHigh != null">
                <line :x1="p.x" :x2="p.x" :y1="p.devHigh" :y2="p.devLow" :style="{ stroke: colorOfLine(line.id) }" stroke-width="1.2" />
                <line :x1="p.x - 3" :x2="p.x + 3" :y1="p.devHigh" :y2="p.devHigh" :style="{ stroke: colorOfLine(line.id) }" stroke-width="1.2" />
                <line :x1="p.x - 3" :x2="p.x + 3" :y1="p.devLow" :y2="p.devLow" :style="{ stroke: colorOfLine(line.id) }" stroke-width="1.2" />
              </template>

              <!-- 派生点画菱形：一眼区分「初始值」与「在其上改过的点」 -->
              <rect
                v-if="p.derived"
                :x="p.x - 3.5"
                :y="p.y - 3.5"
                width="7"
                height="7"
                :transform="'rotate(45 ' + p.x + ' ' + p.y + ')'"
                :style="{ fill: colorOfLine(line.id) }"
                class="mb-dot"
              />
              <circle v-else :cx="p.x" :cy="p.y" r="4" :style="{ fill: colorOfLine(line.id) }" class="mb-dot" />

              <!-- 落在此点右下区域里的点（被它支配）：空心虚线环，一眼看出「它没有单独意义」 -->
              <circle v-if="dominatedIds.has(p.point.id)" :cx="p.x" :cy="p.y" r="8" class="mb-covered-ring" />

              <!-- 斩杀线：达标的点加一圈 -->
              <circle v-if="killLineOn && isAboveKillLine(p)" :cx="p.x" :cy="p.y" r="7" class="mb-kill-ring" />

              <circle v-if="selectedId === p.point.id" :cx="p.x" :cy="p.y" r="10" class="mb-selected-ring" />

              <!-- 三人小头像：位置由 manualBoardChart 排好（贴右边会整体翻到左侧） -->
              <g v-for="(a, ai) in (showAvatars ? p.avatars : [])" :key="'av' + a.agentId + ai" :transform="avatarTransform(p, ai)">
                <template v-if="avatarSrcOf(a.agentId, a.src)">
                  <circle :r="AVATAR_RADIUS" fill="var(--app-inset)" />
                  <image
                    :href="avatarSrcOf(a.agentId, a.src) ?? ''"
                    :x="-AVATAR_RADIUS"
                    :y="-AVATAR_RADIUS"
                    :width="AVATAR_RADIUS * 2"
                    :height="AVATAR_RADIUS * 2"
                    preserveAspectRatio="xMidYMid slice"
                    class="mb-avatar-img"
                  />
                </template>
                <template v-else>
                  <circle :r="AVATAR_RADIUS" :fill="avatarColor(a.agentId)" />
                  <text y="2.4" text-anchor="middle" class="mb-avatar-text">{{ avatarInitial(a.agentId) }}</text>
                </template>
                <circle :r="AVATAR_RADIUS" class="mb-avatar-ring" />
                <title>{{ displayName(a.agentId) }}</title>
              </g>

              <title>{{ pointTitle(p) }}</title>
            </g>
          </g>
        </svg>
      </div>

      <div v-if="chart.unknownVersion.length > 0" class="mb-unknown">
        版本未知（未画进图）：{{ chart.unknownVersion.length }} 个点——成员里有未收录角色（四星 / 测试服新号），
        没有 UP 版本节点，不猜位置。{{ unknownNames }}
      </div>

      <!-- 修改标注：所有派生点做过什么（数据现算，不存清单） -->
      <div v-if="modificationNotes.length > 0" class="mb-mods">
        <div class="mb-mods-title">本图做过的修改（{{ modificationNotes.length }} 个派生点）</div>
        <div v-for="note in modificationNotes" :key="note.id" class="mb-mod">
          <span class="mb-mod-dot" :style="{ background: colorOfLine(note.mainAgentId) }"></span>
          <b>{{ note.label }}</b>
          <span class="mb-mod-base">← {{ note.baseLabel }}</span>
          <span class="mb-mod-lines">{{ note.lines.join('；') }}</span>
        </div>
      </div>

      <!-- 点选后的支配区域清单：虚线框里到底是哪些点（图上只画框，说不出名字） -->
      <div v-if="selectedPlotted" class="mb-covers">
        <div class="mb-mods-title">
          选中的点 · 右下虚线框里：{{ dominatedPairs.length === 0 ? '没有点被它覆盖' : dominatedPairs.length + ' 个更晚更低的点' }}
        </div>
        <div v-for="pair in dominatedPairs" :key="'cp' + pair.id" class="mb-cover-row">
          <span class="mb-mod-dot" :style="{ background: colorOfLine(pair.mainAgentId) }"></span>
          <b>{{ pair.label }}</b>
          <span class="mb-mod-base">不如</span>
          <b>{{ pair.coverLabel }}</b>
          <span class="muted">{{ pair.dpsText }}</span>
        </div>
        <div v-if="dominatedPairs.length === 0" class="muted">
          同一条线上没有「更晚且更低」的点——这个点还没被后面的记录超过。
        </div>
      </div>
    </n-card>

    <!-- ================= P2 人工对账操作台：保留上方旧记录图 ================= -->
    <n-card size="small" :bordered="true" class="mb-block manual-workbench-chart" data-testid="manual-workbench">
      <template #header><span>{{ workbenchMode === 'dual' ? '人工对账操作台 · 新旧场景双图' : '人工对账操作台 · 版本持续线' }}</span></template>
      <template #header-extra>
        <div class="wb-io-actions">
          <n-button size="tiny" @click="exportWorkbenchBoard">导出记录 JSON</n-button>
          <n-button size="tiny" @click="openWorkbenchImport">导入记录 JSON</n-button>
          <n-button size="tiny" :disabled="!workbenchCanExportCsv" data-testid="export-workbench-csv" @click="exportWorkbenchCsv">导出双图 CSV</n-button>
        </div>
      </template>
      <input ref="workbenchImportInput" class="wb-file-input" type="file" accept="application/json,.json" @change="importWorkbenchBoard" />
      <div v-if="workbenchIoError" class="wb-error" role="alert">{{ workbenchIoError }}</div>
      <div v-if="workbenchIoNotice" class="wb-notice" role="status">{{ workbenchIoNotice }}</div>

      <div class="wb-modebar">
        <n-radio-group v-model:value="workbenchMode" size="small" data-testid="workbench-view-mode">
          <n-radio-button value="dual">双场景对比（默认）</n-radio-button>
          <n-radio-button value="versionLines">版本持续线</n-radio-button>
        </n-radio-group>
        <span class="muted">{{ workbenchMode === 'dual' ? '保留 P4 旧点 / 新场景双图与有效单元保存。' : '有序版本 × 独立持续线；编辑保存后重新运行，切 Y / 图例 / 生态位筛选不重算。' }}</span>
      </div>

      <div v-if="workbenchMode === 'dual'" class="wb-sourcebar">
        <label>
          <span>旧点 / 只读来源</span>
          <n-select
            v-model:value="workbenchSourceId"
            size="small"
            filterable
            :options="workbenchPointOptions"
            :disabled="workbenchRunning"
            placeholder="选择旧记录点"
          />
        </label>
        <n-button size="small" type="primary" secondary :disabled="!workbenchSourcePoint?.scene && !workbenchSourcePoint?.poolScene" @click="cloneWorkbench">
          clone 新场景
        </n-button>
        <span v-if="workbenchSourcePoint && !workbenchSourcePoint.scene && !workbenchSourcePoint.poolScene" class="wb-legacy">
          legacy 无 scene：只读展示原人工 DPS；不能 clone、改房间或保存为引擎副本。
        </span>
        <span v-else-if="workbenchSourcePoint" class="muted">旧点逐位不可变；clone 后的新场景独立编辑，完整有效求值后才能另存。</span>
      </div>

      <template v-if="workbenchMode === 'dual' && workbenchDraft">
        <div class="wb-editor-grid">
          <section class="wb-editor-section">
            <h3>新场景房间</h3>
            <WorkbenchRoomPicker v-model="workbenchRoom" :file="catalogStore.bossPresetFile" :disabled="workbenchRunning" />
          </section>
          <section class="wb-editor-section">
            <WorkbenchParams
              v-model:name="workbenchName"
              v-model:codes="workbenchCodes"
              v-model:overrides="workbenchOverrides"
              :scene="workbenchDraft.scenario.scene"
              :slot-names="workbenchSlotNames"
              :disabled="workbenchRunning"
              :running="workbenchRunning"
              @recompute="runWorkbench"
            />
          </section>
        </div>
      </template>
      <VersionScenarioLinesPanel
        v-else-if="workbenchMode === 'versionLines'"
        :schedule="versionSchedule"
        :points="store.points"
        :disabled="workbenchRunning"
        :niche-filter="versionNicheFilter"
        :group-by-niche="versionGroupByNiche"
        @update:niche-filter="versionNicheFilter = $event"
        @update:group-by-niche="versionGroupByNiche = $event"
        @changed="markVersionLinesChanged"
      />

      <div v-if="workbenchMode === 'versionLines' || workbenchDraft" class="wb-runbar">
        <label><span>21Y 指标</span><n-select v-model:value="workbenchMetricId" size="small" :options="workbenchMetricOptions" /></label>
        <label><span>分人槽位（空 = 全队）</span><n-select v-model:value="workbenchSlots" size="small" multiple :options="workbenchSlotOptions" /></label>
        <n-radio-group v-model:value="workbenchExecution" size="small">
          <n-radio-button value="worker">Worker</n-radio-button>
          <n-radio-button value="main">main-worker / 主线程</n-radio-button>
        </n-radio-group>
        <span v-if="workbenchMode === 'versionLines'" class="wb-cost" data-testid="version-evaluation-cost">
          {{ workbenchGridCost }} 格 × 21Y；adapter 有效场景 {{ workbenchCost }} 个，最多 {{ workbenchCost }} 次完整求值。
          UP 前 / missing 不计求值；全 null 禁止运行。切 Y / 图例 / 生态位筛选不重复求值。
        </span>
        <span v-else class="wb-cost">{{ workbenchCost }} 格 × 21Y；预计 {{ workbenchCost }} 次完整求值，切 Y / 图例 / delta 不重复求值。</span>
        <n-button size="small" type="primary" :disabled="workbenchRunning || workbenchCost === 0" data-testid="run-active-workbench" @click="runWorkbench">运行完整对比</n-button>
        <n-button size="small" :disabled="!workbenchRunning" @click="cancelWorkbench">取消</n-button>
      </div>

      <div v-if="workbenchProgress" class="wb-progress" role="status">
        <progress :value="workbenchProgress.pct" max="1"></progress>
        <span>{{ Math.round(workbenchProgress.pct * 100) }}% · {{ workbenchProgress.text }}</span>
      </div>
      <div v-if="workbenchRunError" class="wb-error" role="alert">{{ workbenchRunError }}</div>
      <div v-if="workbenchNotice" class="wb-notice" role="status">{{ workbenchNotice }}</div>
      <div v-for="row in workbenchEvaluationErrors" :key="row" class="wb-error" role="alert">{{ row }}</div>

      <template v-if="workbenchDisplayResult">
        <div class="wb-result-meta">
          <span v-if="workbenchStale" class="wb-stale" data-testid="workbench-stale">stale · 场景已改或尚未完成有效求值；旧读数仅参考，不能保存</span>
          <span v-else-if="activeCachedResult">本次 {{ activeCachedResult.evaluations }} 格完整求值 · {{ (activeCachedResult.durationMs / 1000).toFixed(1) }}s</span>
          <span v-else>已存 / legacy 读数 · 尚未在本次会话重算</span>
          <span>null 断线且绝不补 0；{{ workbenchMode === 'dual' ? '同值可选，旧 = 实线圆点，新 = 虚线菱形。' : 'UP 前 / 缺场景不画点；逐版生效来源见上方 adapter cells。' }}</span>
        </div>
        <ChartLegend
          :items="workbenchDisplayResult.series"
          :color-of="workbenchColorOf"
          :is-visible="workbenchLegend.isVisible"
          :hint="workbenchMode === 'dual' ? '点击图例显隐；delta 基准仍保留旧场景' : '点击图例显隐；只改本地显示，不重新求值'"
          show-all
          @toggle="workbenchLegend.toggle"
          @show-all="workbenchLegend.showAll"
        />
        <div class="wb-environments">
          <div v-for="series in workbenchDisplayResult.series" :key="series.id">
            <b>{{ series.label }} · environmentSummary</b>
            <span>{{ series.environmentSummary || 'N/A · legacy 无环境声明' }}</span>
          </div>
        </div>
        <div v-if="workbenchDeclaredOnly.length > 0" class="wb-declared" data-testid="workbench-declared-only">
          <b>declaredOnly</b><span v-for="row in workbenchDeclaredOnly" :key="row">{{ row }}</span>
        </div>
        <div class="wb-chart-grid" :class="{ 'wb-version-chart': workbenchMode === 'versionLines' }">
          <section>
            <h3>绝对图 · {{ workbenchDisplayResult.metricLabel }}</h3>
            <FreeCompareLineChart
              :levels="workbenchDisplayResult.levels"
              :series="workbenchVisibleSeries"
              :format="formatWorkbenchValue"
              :higher-better="workbenchMetricDef.higherBetter"
              :show-step-gain="false"
              :step-label-all="false"
              @select="selectWorkbenchCell"
            />
          </section>
          <section v-if="workbenchMode === 'dual'">
            <h3>delta 图 · 相对旧场景</h3>
            <FreeCompareLineChart
              :levels="workbenchDisplayResult.levels"
              :series="workbenchVisibleDeltaSeries"
              :format="formatDeltaPercent"
              :higher-better="true"
              :show-step-gain="false"
              :step-label-all="false"
              @select="selectWorkbenchCell"
            />
          </section>
        </div>
        <div v-if="workbenchMode === 'dual'" class="wb-savebar">
          <span v-if="workbenchSelectedEvaluation">
            已选 {{ workbenchSelection?.seriesId }} / x={{ workbenchSelection?.xIndex }} · {{ workbenchSelectedEvaluation.environmentSummary }}
          </span>
          <span v-else>N/A · 请在绝对图或 delta 图选择新场景的有效点</span>
          <n-button size="small" type="primary" :disabled="!workbenchCanSave" @click="saveWorkbenchSelection">另存为新记录副本</n-button>
        </div>
        <div v-if="workbenchMode === 'dual'" class="wb-split-actions">
          <n-button size="small" :disabled="!workbenchCachedResult || workbenchStale || workbenchSplitRunning" @click="runWorkbenchSplit">
            {{ workbenchSplitRunning ? '正在计算同帧四格…' : '计算贡献分解' }}
          </n-button>
          <span>点对选择后懒算；非伤害 / 跨帧 / 缺读数 = N/A，HP 或时长不一致由核心改展总伤。</span>
        </div>
        <div v-if="workbenchMode === 'dual' && workbenchSplitError" class="wb-error" role="alert">{{ workbenchSplitError }}</div>
        <WorkbenchCinemaBreakdown
          v-if="workbenchMode === 'dual'"
          :rows="workbenchSplit?.rows ?? []"
          :eligible="workbenchSplit?.eligible ?? false"
          :reason="workbenchSplitReason"
        />
      </template>
      <div v-else class="wb-empty">{{ workbenchMode === 'dual' ? '选择旧点后可查看 legacy 读数；有 scene 的点先 clone，再运行双场景对比。' : '先新增至少一条版本持续线，再运行完整对比；未知 UP / 缺场景保持 null。' }}</div>
    </n-card>

    <!-- ================= 明细 ================= -->
    <n-card size="small" :bordered="true" class="mb-block">
      <template #header>
        <span>记录明细（{{ tableRows.length }} 个点 · {{ allLines.length }} 条线）</span>
      </template>
      <template #header-extra>
        <span class="muted">点行打开已存现场；图表读数保持不变</span>
      </template>
      <n-data-table
        size="small"
        :columns="columns"
        :data="tableRows"
        :bordered="true"
        :single-line="false"
        :max-height="460"
        :row-props="rowProps"
        :row-key="(r: Row) => r.id"
      />
    </n-card>

    <!-- ================= 选中点详情与现场重放 ================= -->
    <n-card v-if="selectedRow" size="small" :bordered="true" class="mb-block">
      <template #header>
        <span>点详情 · {{ selectedRow.title }}</span>
      </template>
      <template #header-extra>
        <n-button size="tiny" quaternary @click="selectedId = ''">关闭</n-button>
      </template>
      <div class="mb-detail">
        <div class="mb-detail-col">
          <div class="mb-sub-title">读数</div>
          <p>
            DPS <b>{{ fmt(selectedPoint ? selectedPoint.dps : 0, 0) }}</b>
            <span v-if="selectedPoint && selectedPoint.dpsDeviation > 0">± {{ fmt(selectedPoint.dpsDeviation, 0) }}（{{ selectedPoint ? deviationPctText(selectedPoint) : '' }}）</span>
            <span v-else class="muted">（未记偏差）</span>
          </p>
          <p v-if="selectedPoint" class="muted">
            {{ versionLabelOf(selectedPoint.versionNodeId) }} ·
            {{ selectedPoint.dpsSource === 'engine' ? '引擎算过一次' : '手记' }}<template v-if="selectedPoint.note"> · {{ selectedPoint.note }}</template>
          </p>
          <p v-if="selectedCover" class="mb-cover-hint">
            被覆盖：不如左侧更早的「{{ displayNameOfPoint(selectedCover) }}」（{{ fmt(selectedCover.dps, 0) }} DPS）
          </p>
          <template v-if="selectedPoint && selectedPoint.derivedFrom">
            <div class="mb-sub-title">本点相对基点的修改</div>
            <div v-if="selectedDiff.length === 0 && selectedPoint.adjustments.length === 0" class="muted">（参数与基点完全一致，只改了读数）</div>
            <div v-for="(d, i) in selectedDiff" :key="'sd' + i" class="mb-diff-row">{{ diffRowText(d) }}</div>
            <div v-for="(a, i) in selectedPoint.adjustments" :key="'sa' + i" class="mb-diff-row">· {{ a }}</div>
            <div v-if="!basePointOfSelected" class="muted">基点已被删除，只保留基点 id：{{ selectedPoint.derivedFrom }}</div>
          </template>
        </div>
        <div class="mb-detail-col">
          <div class="mb-sub-title">局外参数</div>
          <div v-for="e in selectedParamsOut" :key="'o' + e.key" class="mb-param-line">{{ e.key }}<span class="muted"> = {{ e.value }}{{ e.unit ? ' ' + e.unit : '' }}</span></div>
          <div v-if="selectedParamsOut.length === 0" class="muted">（未记）</div>
          <div class="mb-sub-title">局内参数</div>
          <div v-for="e in selectedParamsIn" :key="'i' + e.key" class="mb-param-line">{{ e.key }}<span class="muted"> = {{ e.value }}{{ e.unit ? ' ' + e.unit : '' }}</span></div>
          <div v-if="selectedParamsIn.length === 0" class="muted">（未记）</div>
        </div>
        <div v-if="selectedBonus" class="mb-detail-col">
          <div class="mb-sub-title">失衡爆发能力</div>
          <p>
            <b>B = {{ fmt(selectedBonus.capacity, 3) }}</b>
            <span class="muted">（c̄ {{ fmt(selectedStunProfile!.coverage, 4) }} → {{ fmt(selectedStunProfile!.axisBaseCoverage ?? selectedStunProfile!.coverage, 4) }}）</span>
          </p>
          <p>
            轴/非轴 <b>{{ fmt((selectedBonus.uplift - 1) * 100, 2) }}%</b>
            <span class="muted">（其中易伤层 {{ fmt((selectedBonus.upliftFromCoverage - 1) * 100, 2) }}%，其余是次数变化）</span>
          </p>
          <p class="muted">
            {{ fmt(selectedStunProfile!.poolDps, 0) }} → {{ fmt(selectedStunProfile!.axisDps, 0) }} DPS
            · 易伤倍率 {{ fmt(selectedStunProfile!.stunVuln, 2) }}×
            · 天花板 +{{ fmt((selectedBonus.ceiling - 1) * 100, 1) }}%
          </p>
          <div v-for="ps in selectedStunProfile!.perSlot" :key="'sp' + ps.agentId" class="mb-param-line">
            {{ ps.name || ps.agentId }}
            <span class="muted"> B = {{ fmt(ps.b, 3) }} · 占伤害 {{ fmt(ps.share * 100, 1) }}%</span>
          </div>
          <p v-if="selectedStunProfile!.perSlot.length === 0" class="muted">（未记分角色）</p>
          <p v-if="selectedStunProfile!.axisSource" class="muted">
            轴来源：{{ selectedStunProfile!.axisSource === 'engine' ? '引擎自推（日志反解）' : '用户预设' }}
          </p>
        </div>
        <div v-if="selectedRanges.length > 0" class="mb-detail-col">
          <div class="mb-sub-title">参数上下限</div>
          <p class="muted" style="margin-bottom: 6px">
            下限 = 可以不打；上限 = 这个配置下的物理约束；<b>中间值是假设，不是实测</b>。
          </p>
          <div v-for="r in selectedRanges" :key="'rg' + r.key" class="mb-param-line">
            {{ r.key }}
            <span class="muted">
              {{ fmt(r.min, 0) }} ~ <b>{{ fmt(r.max, 0) }}</b>{{ r.unit ? ' ' + r.unit : '' }}
              <template v-if="r.mid !== undefined"> · 适度 {{ fmt(r.mid, 0) }}</template>
              <template v-else> · 中间值待定</template>
              <template v-if="r.note">（{{ r.note }}）</template>
            </span>
          </div>
        </div>
      </div>
      <div class="mb-modebar">
        <n-radio-group v-model:value="selectedMode" size="small" data-testid="pool-axis-mode">
          <n-radio-button value="pool">池视图</n-radio-button>
          <n-radio-button value="axis" :disabled="!selectedPoint?.stunProfile?.axisPreset">随点轴视图</n-radio-button>
        </n-radio-group>
        <span class="muted">图表只读存档；送工坊后可改轴，再到「轴对比」并排算伤害；草稿不回写正式点。</span>
        <n-button
          size="small"
          type="primary"
          secondary
          data-testid="send-axis-workshop"
          title="载入该点现场；在失衡轴页编辑，再到轴对比页并排查看不同序列伤害"
          @click="sendSelectedToAxisWorkshop"
        >
          {{ selectedPoint?.stunProfile?.axisPreset ? '编辑此轴 / 多轴对比' : '去工坊捏轴 / 多轴对比' }}
        </n-button>
      </div>
      <InteractionTierComparison
        v-if="selectedScene"
        :rows="tierRows"
        :active-tier="activeInteractionTier"
        :running="tierRunning"
        :results="tierResults"
        :error="tierError"
        @run="runTierComparison"
        @select="selectInteractionTier"
      />
      <PointOverridePanel
        v-bind="pointOverride.panelProps.value"
        @update:overrides="pointOverride.setOverrides"
        @recompute="pointOverride.recompute"
      />
      <div v-if="selectedPool.loading.value" class="muted mb-pool-state">正在重放该点现场…</div>
      <div v-else-if="selectedPool.error.value" class="mb-pool-error">资源池重放失败：{{ selectedPool.error.value }}</div>
      <template v-else>
        <div v-if="selectedPool.pool.value" class="mb-pool-summary">
          总伤害 {{ fmt(selectedPool.pool.value.damage, 0) }} · 迭代 {{ selectedPool.pool.value.resourceResult.iterations }} 次
          {{ selectedPool.pool.value.resourceResult.converged ? '· 已收敛' : '· 未收敛' }}
          · 失衡 {{ selectedPool.pool.value.stunPool?.stunCount ?? 0 }} 次
          · 连携 {{ selectedPool.pool.value.stunPool?.chainCountTotal ?? 0 }} 次
          · 重算 {{ fmt(selectedPool.pool.value.ms, 0) }}ms
        </div>
        <div v-if="selectedPool.pool.value && selectedReplayError !== null" class="mb-replay-check" data-testid="replay-error">
          存档总伤 {{ fmt(selectedBaseDamage ?? 0, 0) }} · 重放 − 存档
          <b>{{ selectedReplayError >= 0 ? '+' : '' }}{{ fmt(selectedReplayError, 6) }}</b>
          <span class="muted">（判据：池误差 0；轴 DPS 误差 ≤ 0.000001）</span>
        </div>
        <div v-if="selectedMode === 'axis' && selectedPool.pool.value" class="mb-axis-detail">
          <div class="mb-axis-title">
            这一档的轴 · <b>{{ selectedAxisDetail.title }}</b>
            <span class="muted">（{{ selectedAxisDetail.note }}；来源：{{ selectedAxisSourceLabel }}）</span>
          </div>
          <p v-if="selectedStunProfile?.axisPreset?.note" class="muted mb-axis-provenance">{{ selectedStunProfile.axisPreset.note }}</p>
          <details v-if="selectedAxisBlocks.length > 0" class="mb-axis-blocks" open data-testid="axis-block-replay">
            <summary>随点轴逐块兑现（{{ selectedAxisBlocks.length }} 块；sequence / skipped 均来自本次轴重放）</summary>
            <div class="mb-axis-table-wrap">
              <table class="mb-axis-table">
                <thead><tr><th>窗</th><th>块</th><th>槽位</th><th>招式</th><th>声明 t</th><th>请求次数</th><th>实际 t</th><th>兑现 / 跳过</th></tr></thead>
                <tbody>
                  <tr v-for="row in selectedAxisBlocks" :key="row.window + ':' + row.actionIndex" :class="'mb-axis-block-' + row.status">
                    <td>{{ row.window }}</td><td>{{ row.actionIndex + 1 }}</td>
                    <td>{{ selectedPool.pool.value?.slotLabels[row.slot] ?? row.slot + 1 }}</td>
                    <td>{{ selectedAxisNameOf(row.slot, row.moveId) }}<span class="muted"> · {{ row.moveId }}</span></td>
                    <td>{{ fmt(row.declaredStartTime, 2) }}s</td><td>{{ fmt(row.requestedCount, 3) }}</td>
                    <td>{{ actualStartTimesText(row) }}</td>
                    <td>{{ axisBlockStatusText(row) }}<template v-if="row.executedCount > 0">（{{ fmt(row.executedCount, 3) }} 次）</template></td>
                  </tr>
                </tbody>
              </table>
            </div>
          </details>
          <div v-if="selectedAxisDetail.skipTotals.length > 0" class="mb-axis-skips">
            跳过原因：
            <span v-for="(item, index) in selectedAxisDetail.skipTotals" :key="item.reason" class="mb-axis-skip-tag">
              {{ item.text }} <b>{{ item.count }}</b> 招<template v-if="index < selectedAxisDetail.skipTotals.length - 1">、</template>
            </span>
          </div>
          <div v-if="selectedAxisDetail.skipped.length > 0" class="mb-axis-list">
            <div class="muted">被跳过的动作（{{ selectedAxisDetail.skipped.length }} 条）</div>
            <div v-for="(item, index) in selectedAxisDetail.skipped" :key="'skip' + index" class="mb-axis-row mb-axis-row-skip">
              <span class="mb-axis-slot">{{ selectedPool.pool.value.slotLabels[item.slot] ?? (item.slot + 1) + ' 号位' }}</span>
              <span class="mb-axis-move">{{ item.name }}</span>
              <span class="mb-axis-reason">{{ item.reasonText }}</span>
            </div>
          </div>
          <div v-if="selectedAxisDetail.executed.length > 0" class="mb-axis-list">
            <div class="muted">轴内实际执行（{{ selectedAxisDetail.executed.length }} 条）</div>
            <div v-for="(item, index) in selectedAxisDetail.executed" :key="'exec' + index" class="mb-axis-row">
              <span class="mb-axis-slot">{{ selectedPool.pool.value.slotLabels[item.slot] ?? (item.slot + 1) + ' 号位' }}</span>
              <span class="mb-axis-move">{{ item.name }}</span>
              <span class="mb-axis-count">{{ fmt(item.count, 2) }} 次<template v-if="Math.abs(item.inAxisCount - item.count) > 1e-9">（窗内 {{ fmt(item.inAxisCount, 2) }}）</template></span>
            </div>
          </div>
          <div v-else-if="selectedAxisDetail.kind !== 'none'" class="mb-axis-empty muted">
            引擎这一档没有执行任何轴内动作（轴被弃或全被门控掉）。
          </div>
        </div>
        <ResourcePoolView
          :snapshot="selectedPool.pool.value"
          :title="selectedPoolTitle"
          :reason="selectedPoolReason"
        />
      </template>
      <PointModificationLegend :legends="pointOverride.allLegends.value" />
    </n-card>
  </div>
</template>
<script setup lang="ts">
/**
 * 人工记录板页（「规划 · 人工记录板」Tab）——**纯展示，数据由 agent 录入**。
 *
 * ## 用户口径（2026-11-29，两轮都是裁决）
 * 第一轮：「横轴版本号、纵轴 dps，有点有线：线 = 一个主C连接的不同版本的不同新队友组成的新队伍；
 *  点 = 队伍在当前版本（队伍中最新角色的 up 版本）的 dps……需要标注该图做了哪些修改」。
 * 第二轮：「录入和导入导出删除不需要，录入我自己让agent做。也不需要分享，想分享的会截图。
 *  左上角不用标注主c，不然后面多了就不好看了。可以有附加功能，比如点旁边显示对应三人小头像，
 *  斩杀线视角，表达一个点右下角区域被覆盖的，更晚更低伤害的点不如这个左上角的点。」
 *
 * ⇒ 上方旧记录图**没有**录入表单、没有删除；左上也**没有**主 C 图例（改成右上的一行统计 +
 *  右上角多选筛选，线与点旁不再有文字标注）。正式数据源 = `data/manualBoardData.ts`（agent 写）。
 *  P2 操作台独立提供显式 JSON 导入/导出与 clone；工坊改轴和本页有效求值都只保存独立副本，不改旧点。
 *
 * ## 三个附加功能
 * ① **三人小头像**：每个点右侧三个圆（主 C 在前）。有图（点的 `avatars`）就画图，没图画属性色首字圆点——
 *    仓库目前几乎没角色图，所以「缺图」是常态，必须好看且不空。
 * ② **斩杀线视角**：横线 = Boss 总血 ÷ 战斗时间；默认读当前计算器配置，可手填覆盖。
 *    达标的点加一圈蓝环。⚠ 这是**参考线**不是引擎结论（不扣无敌时间、不考虑失衡）——页面上明写。
 * ③ **覆盖（支配）关系**：点 A「覆盖」点 B ⇔ A 更早且 DPS 不低于 B。B 的右下区域已被 A 证明过，
 *    所以 B 的虚线环 + 可选底色矩形表示「它不如左上角那个点」。
 *
 * ## 图表读数与详情重放
 * 图表和覆盖关系只读取点上已存的 DPS / 偏差；打开详情后才按该点结构化 scene 在隔离场景重放。
 * 点覆盖也只在该 scene 上重算，不改 UI store，不替换图表读数。
 *
 * 2026-12-02 新增唯一显式写回入口：点击「编辑此轴」才把随点轴 scene 恢复到主配置并进入排轴工坊；
 * 工坊与多序列对比里的用户草稿不回写正式记录点。普通池/轴详情重放仍严格隔离。
 *
 * @fact ui:人工记录板/轴编辑入口 口径: 正式点保持只读；仅点击编辑此轴才恢复随点轴scene到主配置并进入排轴工坊，多序列草稿不回写正式点 | 据 用户@2026-12-02「方便用户改轴，看看不同轴分别是什么伤害」 | 验 src/composables/__tests__/manualBoardAxisWorkshop.test.ts + scripts/ui-check.mjs人工板到排轴工坊实机路径 | 锚 src/views/ManualBoardPage.vue#sendSelectedToAxisWorkshop | 信 确认
 * ⟳复核: 若新增其他会恢复主配置或保存草稿的入口、工坊跳转或隔离重放通道改变，或用户复现未点「编辑此轴」就污染当前队伍，则实机走正式点→编辑→工坊→多序列→返回，重核唯一显式移交边界并修掉绕路写回；草稿不得写正式点 | 到期 2026-12-31
 */
import { computed, h, onBeforeUnmount, ref, watch } from 'vue'
import { NButton, NCard, NCheckbox, NDataTable, NInputNumber, NRadioButton, NRadioGroup, NSelect } from 'naive-ui'
import type { DataTableColumns } from 'naive-ui'
import { assignTeamColors, teamColorOf } from '@/composables/teamColors'
import {
  coveredPointIds,
  diffRowText,
  groupByMain,
  killLineDpsOf,
  membersOf,
  paramDiff,
  paramsInGroup,
  pointAxisSceneOf,
  pointPoolSceneOf,
  axisBlockReplayRows,
  stunBonusOf,
  type BoardPoint,
  type ReleaseAxis,
} from '@/composables/manualBoard'
import {
  AVATAR_RADIUS,
  MANUAL_BOARD_SVG_WIDTH,
  buildManualBoardChart,
  manualBoardSvgHeight,
  type PlottedPoint,
} from '@/composables/manualBoardChart'
import { VERSION_NODES, nodeIndexOf, releaseNodeOf } from '@/data/versionTimeline'
import { useManualBoardStore, type ManualBoardStore } from '@/stores/manualBoard'
import { useCatalogStore } from '@/stores/catalog'
import { useConfigStore } from '@/stores/config'
import { fmt } from '@/utils/format'
import { getImageUrl } from '@/utils/image'
import { useCurvePointPool } from '@/composables/curvePointPool'
import { axisMoveNameResolver } from '@/composables/axisMoveName'
import { AXIS_SKIP_REASON_TEXT, axisDetailOf } from '@/composables/axisMarker'
import { axisStateOf } from '@/composables/difficultyAxis'
import PointOverridePanel from '@/components/PointOverridePanel.vue'
import PointModificationLegend from '@/components/PointModificationLegend.vue'
import ResourcePoolView from '@/components/ResourcePoolView.vue'
import { usePointOverride } from '@/composables/usePointOverride'
import { usePointOverrideStore } from '@/stores/pointOverride'
import InteractionTierComparison from '@/components/InteractionTierComparison.vue'
import { cloneConfigState, withAnalysisScenario } from '@/composables/analysisScenario'
import { restoreStateDelta } from '@/composables/configDelta'
import { useUiStore } from '@/stores/ui'
import {
  computeInteractionTierRows,
  type InteractionTier,
  type InteractionTierRow,
} from '@/composables/teamComparePointScenes'
import { INTERACTION_COUNT_KEYS } from '@/composables/interactionControls'
import { interactionFieldTypeOf } from '@/composables/agentMechanicView'
import type { InteractionItem, TeamPreset } from '@/types/teamPreset'
import type { PointScene } from '@/types/configDelta'
import type { PointOverride, PointRecomputeResult } from '@/types/pointOverride'
import WorkbenchRoomPicker from '@/components/manualBoard/WorkbenchRoomPicker.vue'
import WorkbenchParams, {
  cloneManualBoardScenario,
  saveManualBoardDerivedCell,
  withManualBoardRoom,
  workbenchCellForSave,
} from '@/components/manualBoard/WorkbenchParams.vue'
import WorkbenchCinemaBreakdown from '@/components/manualBoard/WorkbenchCinemaBreakdown.vue'
import VersionScenarioLinesPanel from '@/components/manualBoard/VersionScenarioLinesPanel.vue'
import FreeCompareLineChart from '@/components/charts/FreeCompareLineChart.vue'
import ChartLegend from '@/components/charts/ChartLegend.vue'
import { runWorkbenchComparison } from '@/workers/freeCompareClient'
import { projectWorkbenchResult, workbenchCellAt, type FreeCompareResult } from '@/composables/freeCompare/engine'
import type { SeriesSpec, WorkBenchVariable, WorkbenchScenario, WorkbenchSetupCode } from '@/composables/freeCompare/axes'
import type { WorkbenchRoomSelection } from '@/composables/bossRoom'
import {
  manualBoardDataset,
  manualBoardDeltaPanels,
  manualBoardResultFromPoints,
  manualBoardSeriesSpec,
  manualBoardVariable,
} from '@/composables/manualBoardDataset'
import { datasetCsv } from '@/composables/analysis/dataset'
import { METRICS, formatMetric, metricDef, metricOptions } from '@/composables/freeCompare/metrics'
import { formatDeltaPercent } from '@/composables/freeCompare/views'
import { useSeriesFilter } from '@/composables/seriesFilter'
import { colorOf as workbenchColorOf } from '@/composables/charts/agentPresentation'
import { runWorkbenchTwoFactorSplit, type TwoFactorDamageSplit } from '@/composables/manualBoardCinemaSplit'
import type { EvaluateWorkbenchPointInput, EvaluateWorkbenchPointResult } from '@/composables/pointRecompute'
import { adaptVersionScenarioLines } from '@/composables/versionScenarioLines'

const store: ManualBoardStore = useManualBoardStore()
const catalogStore = useCatalogStore()
const configStore = useConfigStore()
const uiStore = useUiStore()

/** 版本轴注入：与时间图表页同一份数据（data/versionTimeline） */
const axis: ReleaseAxis = {
  nodeIndexOf: (id: string) => nodeIndexOf(id),
  releaseNodeOf: (id: string) => releaseNodeOf(id),
}

const svgHeight = manualBoardSvgHeight()

// ---------------------------------------------------------------- 展示用的名字 / 颜色

/** 角色名（未收录回落 id；不在这里维护名字表） */
function displayName(agentId: string): string {
  return agentId ? catalogStore.agentName(agentId) : ''
}

/**
 * 属性色（catalog 的 `attribute`，**英文键**：physical / fire / electric / ice / ether / wind / lumiflux）。
 * 值 = UI_THEME_GUIDE §5 的 ZZZ 品牌属性色（数据色：明暗同值、不跟随主题）。
 * ⚠ 别按中文键写：catalog 里是英文键，写成中文会全落兜底灰（实测踩过）。
 */
const ELEMENT_COLOR: Record<string, string> = {
  electric: '#2EB6FF', ice: '#3FE0E3', fire: '#FF5522', physical: '#F0D12A', ether: '#FE427E',
  wind: '#A4C0F4', lumiflux: '#FFA7DB',
  电: '#2EB6FF', 冰: '#3FE0E3', 火: '#FF5522', 物理: '#F0D12A', 以太: '#FE427E', 风: '#A4C0F4', 流明: '#FFA7DB',
}

function avatarColor(agentId: string): string {
  const el = catalogStore.getAgent(agentId)?.attribute ?? ''
  return ELEMENT_COLOR[el] ?? 'var(--fg-3)'
}

/**
 * 成员头像 URL：走仓库既有的 `getImageUrl`（本地优先 → 远程直图 → null），
 * 与角色卡 / 资源页同一条链。数据侧（catalog `images.icon`）有图就一定有。
 * 点的 `avatars[agentId]` 仍然优先（覆盖单点，比如测试服角色的临时图）。
 */
function avatarSrcOf(agentId: string, override?: string | null): string | null {
  if (override) return override
  return getImageUrl(catalogStore.getAgent(agentId)?.images)
}

/** 首字（中文取第一个字；英文取首字母大写） */
function avatarInitial(agentId: string): string {
  const name = displayName(agentId)
  if (!name) return '?'
  return name.slice(0, 1).toUpperCase()
}

/** 点的展示名：标注名优先，否则「主C + 队友」拼 */
function labelOf(p: BoardPoint): string {
  if (p.label) return p.label
  return membersOf(p).map(displayName).filter(Boolean).join(' + ') || p.id
}

function displayNameOfPoint(p: BoardPoint): string {
  return labelOf(p)
}

function versionLabelOf(nodeId: string): string {
  if (!nodeId) return '版本未知'
  return VERSION_NODES.find(n => n.id === nodeId)?.label ?? nodeId
}

function deviationPctText(p: BoardPoint): string {
  if (!(p.dps > 0) || !(p.dpsDeviation > 0)) return '—'
  return '±' + ((p.dpsDeviation / p.dps) * 100).toFixed(1) + '%'
}

/** 全量线（未筛选）——筛选必须传导到轴与明细，故只在这里分组一次 */
const allLines = computed(() => groupByMain(store.points, axis))

/**
 * 主 C 筛选：右上角多选（用户：「左上角不用标注主c，不然后面多了就不好看了」）。
 * 空 = 全部；不做图例点击显隐——那会在左上角堆一排色块，正是用户要去掉的东西。
 */
const mainFilter = ref<string[]>([])
const mainOptions = computed(() => allLines.value.map(l => ({
  value: l.mainAgentId,
  label: displayName(l.mainAgentId),
})))

const visibleLines = computed(() => {
  const picked = mainFilter.value
  if (picked.length === 0) return allLines.value
  const keep = new Set(picked)
  return allLines.value.filter(l => keep.has(l.mainAgentId))
})

/** 主 C → 线色：按可见清单编号（同屏可分辨），清单外走稳定哈希兜底（永不返回灰） */
const lineColors = computed(() => assignTeamColors(visibleLines.value.map(l => l.mainAgentId)))
function colorOfLine(id: string): string {
  return teamColorOf(id, lineColors.value)
}

// ---------------------------------------------------------------- 斩杀线（一个按钮，不是独立视角）

/** 斩杀线开关（用户 2026-11-29：「斩杀线视角不需要单独做一个页面，只是一个按钮就行」） */
const killLineOn = ref(false)
const showDeviation = ref(true)
/** 三人小头像开关：点多了会挤，关掉只留点 */
const showAvatars = ref(true)

/** 手填斩杀线（null = 跟随当前 Boss 配置） */
const killLineOverride = ref<number | null>(null)

/** 自动斩杀线 = 当前 Boss 血量 ÷ 战斗时间（读 config，不改 config） */
const autoKillLine = computed(() => killLineDpsOf(configStore.enemy.hp, configStore.enemy.battleTime))

const killLineDps = computed<number | null>(() => {
  if (!killLineOn.value) return null
  return killLineOverride.value ?? autoKillLine.value ?? null
})

const killLineNote = computed(() => {
  const boss = configStore.enemy
  const manual = killLineOverride.value
  if (manual == null && autoKillLine.value == null) return '当前 Boss 配置没有血量/时长，手填一条，或关掉斩杀线'
  const base = 'Boss 血 ' + fmt(boss.hp, 0) + ' ÷ ' + fmt(boss.battleTime, 0) + 's = ' + fmt(autoKillLine.value ?? 0, 0) + ' DPS'
  return manual == null ? base + '（自动）' : base + '；已手填 ' + fmt(manual, 0)
})

// ---------------------------------------------------------------- 图

const chart = computed(() => buildManualBoardChart({
  lines: visibleLines.value,
  width: MANUAL_BOARD_SVG_WIDTH,
  nameOf: displayName,
  axis,
  killLineDps: killLineDps.value,
  killLineNote: killLineNote.value,
}))

/** 头像组里单个头像的位移（组长由 manualBoardChart 算好：右排不下就整体翻到左侧） */
function avatarTransform(p: PlottedPoint, index: number): string {
  const a = p.avatarAnchor
  const step = AVATAR_RADIUS * 2 - 1
  const x = a.x + AVATAR_RADIUS + index * step
  return 'translate(' + x.toFixed(2) + ',' + a.y.toFixed(2) + ')'
}

/** 斩杀线视角下，这个点是否达标 */
function isAboveKillLine(p: PlottedPoint): boolean {
  const line = chart.value.killLine
  return line != null && p.point.dps >= line.value
}

/** 图上的点悬浮说明 */
function pointTitle(p: PlottedPoint): string {
  const pt = p.point
  const dev = pt.dpsDeviation > 0 ? ' ± ' + fmt(pt.dpsDeviation, 0) + '（' + deviationPctText(pt) + '）' : ''
  const tag = pt.derivedFrom ? '（派生）' : ''
  const cover = p.coveredById ? ' · 被 ' + displayName(pt.mainAgentId) + ' 线上的更早点覆盖' : ''
  return labelOf(pt) + tag + ' · ' + versionLabelOf(pt.versionNodeId) + ' · DPS ' + fmt(pt.dps, 0) + dev + cover
}

/**
 * 选中的那个点在图上的位置（= 支配区域的左上角）。
 * 用户口径：「点击一个点后，给他向下和向右画虚线，右下角淡白色填充就行」——
 * 所以支配区域是**点选出来的**，不是常驻的背景。
 */
const selectedPlotted = computed<PlottedPoint | null>(() => {
  if (!selectedId.value) return null
  for (const line of chart.value.lines) {
    const hit = line.points.find(p => p.point.id === selectedId.value)
    if (hit) return hit
  }
  return null
})

/**
 * 落在选中点右下区域里的点（同一主 C）：更晚且 DPS 更低 —— 它们已被选中点证明过。
 * 只算**同一主 C**：跨主 C 是不同构筑路线，不构成支配（与 `manualBoard#coveringPointOf` 同口径）。
 */
const dominatedIds = computed<Set<string>>(() => {
  const anchor = selectedPlotted.value
  const out = new Set<string>()
  if (!anchor) return out
  for (const line of chart.value.lines) {
    if (line.id !== anchor.point.mainAgentId) continue
    for (const p of line.points) {
      if (p.point.id === anchor.point.id) continue
      if (p.x > anchor.x && p.point.dps < anchor.point.dps) out.add(p.point.id)
    }
  }
  return out
})

const unknownNames = computed(() => chart.value.unknownVersion.map(labelOf).join('、'))

// ---------------------------------------------------------------- 覆盖关系一览

/**
 * 选中点支配到的点（图上那个虚线框里到底是谁）。
 * 与 `dominatedIds` 同源（同一份判定），这里只是把 id 翻成可读文字；顺序按版本。
 */
const dominatedPairs = computed(() => {
  const anchor = selectedPlotted.value
  if (!anchor) return []
  const out: Array<{ id: string; label: string; coverLabel: string; mainAgentId: string; dpsText: string }> = []
  for (const line of chart.value.lines) {
    if (line.id !== anchor.point.mainAgentId) continue
    for (const p of line.points) {
      if (!dominatedIds.value.has(p.point.id)) continue
      out.push({
        id: p.point.id,
        label: labelOf(p.point),
        coverLabel: labelOf(anchor.point),
        mainAgentId: line.id,
        dpsText: fmt(p.point.dps, 0) + ' vs ' + fmt(anchor.point.dps, 0) + ' DPS',
      })
    }
  }
  return out
})

// ---------------------------------------------------------------- 修改标注（现算）

interface ModificationNote {
  id: string
  label: string
  baseLabel: string
  mainAgentId: string
  lines: string[]
}

/**
 * 本图做过的修改 = 每个派生点的「基点 → 本点」差异。
 * **不做去重合并**：两个派生点即使改了同一项也各占一行——图上要能回答「哪个点改了什么」。
 */
const modificationNotes = computed<ModificationNote[]>(() => {
  const byId = new Map(store.points.map(p => [p.id, p]))
  const visible = new Set(visibleLines.value.map(l => l.mainAgentId))
  const out: ModificationNote[] = []
  for (const p of store.points) {
    if (!p.derivedFrom) continue
    if (!visible.has(p.mainAgentId)) continue
    const base = byId.get(p.derivedFrom)
    const rows = base ? paramDiff(base.params, p.params) : []
    const lines = [...rows.map(diffRowText), ...p.adjustments]
    if (lines.length === 0 && base) lines.push('（参数未改，只改了读数）')
    if (lines.length === 0) lines.push('基点已删除（' + p.derivedFrom + '）')
    out.push({
      id: p.id,
      label: labelOf(p),
      baseLabel: base ? labelOf(base) : '基点已删除',
      mainAgentId: p.mainAgentId,
      lines,
    })
  }
  return out
})

// ---------------------------------------------------------------- 明细表

interface Row {
  id: string
  title: string
  main: string
  members: string
  version: string
  dps: number
  deviation: string
  derived: string
  covered: string
  note: string
  color: string
}

const coveredById = computed(() => coveredPointIds(store.points, axis))

const columns: DataTableColumns<Row> = [
  { title: '点', key: 'title', minWidth: 190, ellipsis: { tooltip: true } },
  {
    // 左上角不再堆图例（用户 2026-11-29：「不然后面多了就不好看了」）⇒ 色点挪到这里，
    // 明细与线仍然同源一个 colorOfLine
    title: '主 C',
    key: 'main',
    width: 120,
    render: r => h('span', { class: 'mb-main-cell' }, [
      h('span', { class: 'mb-mod-dot', style: { background: r.color } }),
      r.main,
    ]),
  },
  { title: '队伍', key: 'members', minWidth: 200, ellipsis: { tooltip: true } },
  { title: '版本', key: 'version', width: 110 },
  { title: 'DPS', key: 'dps', width: 110, align: 'right', render: r => fmt(r.dps, 0) },
  { title: '偏差', key: 'deviation', width: 130, align: 'right' },
  { title: '类型', key: 'derived', width: 80 },
  { title: '覆盖', key: 'covered', width: 90 },
  { title: '备注', key: 'note', minWidth: 160, ellipsis: { tooltip: true } },
]

const tableRows = computed<Row[]>(() => {
  const rows: Row[] = []
  for (const line of visibleLines.value) {
    for (const p of line.points) {
      const coverId = coveredById.value.get(p.id)
      rows.push({
        id: p.id,
        title: labelOf(p),
        main: displayName(p.mainAgentId),
        members: p.teammates.map(displayName).join(' + ') || '（未填）',
        version: versionLabelOf(p.versionNodeId),
        dps: p.dps,
        deviation: p.dpsDeviation > 0 ? '± ' + fmt(p.dpsDeviation, 0) + '（' + deviationPctText(p) + '）' : '—',
        derived: p.derivedFrom !== null ? '派生' : '初始',
        covered: coverId ? '被覆盖' : '—',
        note: p.note,
        color: colorOfLine(line.mainAgentId),
      })
    }
  }
  return rows
})

function rowProps(row: Row): Record<string, unknown> {
  return { style: 'cursor: pointer', onClick: () => { selectedId.value = row.id } }
}

// ---------------------------------------------------------------- 选中点详情（只读）

const selectedId = ref('')
const selectedPoint = computed(() => (selectedId.value ? store.pointById(selectedId.value) : undefined))
const selectedRow = computed(() => tableRows.value.find(r => r.id === selectedId.value))
const basePointOfSelected = computed(() => {
  const p = selectedPoint.value
  return p && p.derivedFrom ? store.pointById(p.derivedFrom) : undefined
})
const selectedDiff = computed(() => {
  const p = selectedPoint.value
  const base = basePointOfSelected.value
  return p && base ? paramDiff(base.params, p.params) : []
})
const selectedParamsOut = computed(() => selectedPoint.value ? paramsInGroup(selectedPoint.value.params, 'outOfCombat') : [])
const selectedParamsIn = computed(() => selectedPoint.value ? paramsInGroup(selectedPoint.value.params, 'inCombat') : [])

/** 选中点的失衡爆发能力读数（没记 ⇒ undefined，页面不画那一栏） */
const selectedStunProfile = computed(() => selectedPoint.value?.stunProfile)
const selectedBonus = computed(() => (selectedStunProfile.value ? stunBonusOf(selectedStunProfile.value) : undefined))

/** 参数上下限（用户口径 2026-11-29：用难度曲线的上下限表示，不用实测值） */
const selectedRanges = computed(() => selectedStunProfile.value?.bounds?.ranges ?? [])

const selectedPool = useCurvePointPool()
const selectedMode = ref<'pool' | 'axis'>('pool')
// 从工坊保存副本后回到原图：副本已带全局轴 DPS，默认打开轴视图，避免拿池场景核对轴读数。
watch(() => store.focusPointId, id => {
  if (!id || !store.pointById(id)) return
  selectedId.value = id
  selectedMode.value = store.pointById(id)?.stunProfile?.axisPreset ? 'axis' : 'pool'
  store.focusPointId = ''
}, { immediate: true })
const activeOverrideId = ref('')
const ownedOverrideKeys = new Set<string>()
const pointOverride = usePointOverride(() => activeOverrideId.value, { title: '修改这一点（局部重算）' })
const pointOverrideStore = usePointOverrideStore()
const activeInteractionTier = ref<InteractionTier>('manual')
const tierRows = ref<InteractionTierRow[]>([])
const tierRunning = ref(false)
const tierError = ref('')
let tierRunSerial = 0

const selectedScene = computed<PointScene | undefined>(() => {
  const point = selectedPoint.value
  if (!point) return undefined
  return selectedMode.value === 'axis' ? pointAxisSceneOf(point) : pointPoolSceneOf(point)
})
const selectedPoolTitle = computed(() => (selectedRow.value?.title ?? '') + (selectedMode.value === 'axis' ? ' · 轴视图' : ' · 池视图'))
const selectedPoolReason = computed(() => {
  const point = selectedPoint.value
  if (!point?.scene) return '该点没有保存结构化 scene；参数说明文本仅供阅读，不会被解析成计算输入。'
  if (selectedMode.value === 'axis' && !pointAxisSceneOf(point)) {
    return '该点没有随点保存有效轴；不会读取当前 UI 预设，也不会拿池结果冒充轴结果。'
  }
  return ''
})
const selectedAxisSourceLabel = computed(() => {
  const profile = selectedStunProfile.value
  if (profile?.axisSource === 'engine') return '引擎自推 · 随点静态存档'
  if (profile?.axisSource === 'preset') return '用户预设 · ' + (profile.axisPreset?.name ?? profile.axisPreset?.id ?? '未保存')
  return '未记录'
})
const selectedAxisNameOf = computed(() => {
  const pool = selectedPool.pool.value
  return axisMoveNameResolver({
    agentIdOf: slot => pool?.slotAgentIds[slot] ?? '',
    skillsOf: agentId => catalogStore.getAgentSkills(agentId),
  })
})
const selectedAxisDetail = computed(() => {
  const pool = selectedPool.pool.value
  const state = axisStateOf({
    resourceResult: { value: pool?.resourceResult ?? null },
    stackTraversalResult: { value: pool?.axisStack ?? null },
  })
  return axisDetailOf(state, pool?.axisStack ?? null, selectedAxisNameOf.value)
})
const selectedAxisBlocks = computed(() => selectedMode.value === 'axis'
  ? axisBlockReplayRows(selectedStunProfile.value?.axisPreset, selectedPool.pool.value?.axisStack)
  : [])
function actualStartTimesText(row: (typeof selectedAxisBlocks.value)[number]): string {
  return row.actualStartTimes.length ? row.actualStartTimes.map(time => fmt(time, 2)).join(' / ') : '—'
}
function axisBlockStatusText(row: (typeof selectedAxisBlocks.value)[number]): string {
  const reasons = [...new Set(row.skippedReasons)].map(reason => AXIS_SKIP_REASON_TEXT[reason]).join('、')
  if (row.status === 'zero') return '0 次（池无此直接执行）'
  if (row.status === 'skipped') return '整块跳过 · ' + (reasons || '引擎门控')
  if (row.status === 'partial') return '部分执行 / 跳过 · ' + reasons
  if (row.status === 'missing') return '未兑现（无 sequence / skipped 记录）'
  return '已执行'
}

function numberOrNull(value: unknown): number | null {
  const number = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(number) ? number : null
}
function stateOfScene(scene: PointScene): Record<string, unknown> { return { ...scene.base, ...scene.delta } }
function battleTimeOf(scene: PointScene | undefined): number | null {
  if (!scene) return null
  const enemy = stateOfScene(scene).enemy as Record<string, unknown> | undefined
  return numberOrNull(enemy?.battleTime)
}
const selectedBaseDamage = computed(() => {
  const point = selectedPoint.value
  const battleTime = battleTimeOf(selectedScene.value)
  if (!point || battleTime === null || battleTime <= 0) return null
  const dps = selectedMode.value === 'axis' ? point.stunProfile?.axisDps : (point.stunProfile?.poolDps ?? point.dps)
  return typeof dps === 'number' ? dps * battleTime : null
})
const selectedReplayError = computed(() => {
  const damage = selectedPool.pool.value?.damage
  const base = selectedBaseDamage.value
  return damage === undefined || base === null ? null : damage - base
})
function cleanupOverrides(): void {
  for (const key of ownedOverrideKeys) pointOverrideStore.unregister(key)
  ownedOverrideKeys.clear()
  activeOverrideId.value = ''
}
async function activateScene(scene: PointScene | undefined, key: string, label: string, baseDamage: number | null): Promise<void> {
  selectedPool.clear()
  if (!scene || !key) { activeOverrideId.value = ''; return }
  activeOverrideId.value = key
  ownedOverrideKeys.add(key)
  const state = stateOfScene(scene)
  const team = Array.isArray(state.team) ? state.team : []
  const slots = team.flatMap((raw, index) => {
    const row = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : null
    if (!row || typeof row.agentId !== 'string' || !row.agentId) return []
    const agentId = row.agentId
    return [{
      slot: numberOrNull(row.slot) ?? index,
      name: catalogStore.getAgent(agentId)?.name?.zhCN ?? agentId,
      cinema: numberOrNull(row.cinemaLevel) ?? 0,
      mod: numberOrNull(row.wEngineModLevel) ?? 1,
      potential: numberOrNull(row.potentialLevel) ?? 6,
    }]
  })
  const enemy = state.enemy && typeof state.enemy === 'object' && !Array.isArray(state.enemy)
    ? state.enemy as Record<string, unknown> : {}
  pointOverride.register({
    label,
    subtitle: '按该点冻结现场重放；池 / 轴 / 交互档各有独立覆盖',
    scene, baseDamage, slots,
    enemy: { hp: numberOrNull(enemy.hp), battleTime: numberOrNull(enemy.battleTime), stunCountLock: numberOrNull(enemy.stunCountLock) },
  })
  await selectedPool.load(scene)
}

watch([() => selectedRow.value?.id, selectedMode], ([id, mode], _previous, onCleanup) => {
  tierRunSerial += 1
  tierRows.value = []
  tierError.value = ''
  tierRunning.value = false
  activeInteractionTier.value = 'manual'
  cleanupOverrides()
  selectedPool.clear()
  onCleanup(cleanupOverrides)
  if (!id) return
  const point = store.pointById(id)
  if (!point) return
  void activateScene(selectedScene.value, 'manualBoard:' + id + ':' + mode + ':manual',
    (point.label || selectedRow.value?.title || point.id) + (mode === 'axis' ? ' · 轴视图' : ' · 池视图'), selectedBaseDamage.value)
}, { immediate: true })

const tierResults = computed<Record<string, PointRecomputeResult | undefined>>(() =>
  Object.fromEntries(tierRows.value.map(row => [row.pointId, pointOverrideStore.resultOf(row.pointId) ?? undefined])),
)
async function selectInteractionTier(tier: InteractionTier): Promise<void> {
  const row = tierRows.value.find(item => item.tier === tier)
  if (!row) return
  activeInteractionTier.value = tier
  await activateScene(row.scene, row.pointId, (selectedRow.value?.title ?? row.pointId) + ' · ' + row.label, row.damage)
}
function interactionItemsOfScene(scene: PointScene): InteractionItem[] {
  const common: Record<string, string> = {
    parryCount: 'parry', dodgeCounterCount: 'dodge', blockCount: 'block', perfectBlockCount: 'perfectBlock',
    tauntCancelCount: 'tauntCancel', claretBurialInterruptCount: 'claretBurialInterrupt', yixuanPerfectBlockCount: 'yixuanPerfectBlock',
  }
  const team = stateOfScene(scene).team
  if (!Array.isArray(team)) return []
  const out: InteractionItem[] = []
  team.forEach((raw, slot) => {
    const row = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {}
    const agentId = typeof row.agentId === 'string' ? row.agentId : ''
    for (const field of INTERACTION_COUNT_KEYS) {
      const count = numberOrNull(row[field])
      if (count === null || count <= 0) continue
      const type = interactionFieldTypeOf(agentId, field) ?? common[field]
      if (type) out.push({ type, count, slot })
    }
  })
  return out
}
async function runTierComparison(): Promise<void> {
  const point = selectedPoint.value
  const scene = selectedScene.value
  if (!point || !scene) { tierError.value = '该模式没有可重放现场'; return }
  const request = ++tierRunSerial
  const sourceKey = point.id + ':' + selectedMode.value
  tierRunning.value = true
  tierError.value = ''
  try {
    const rows = await withAnalysisScenario(s => computeInteractionTierRows(s, {
      sourceScene: scene,
      // computeInteractionTierRows 只消费 interactions；manual 必须从冻结 scene 恢复手填次数。
      preset: { interactions: interactionItemsOfScene(scene) } as TeamPreset,
      identity: { kind: 'scatter', runId: 'manualBoard:' + selectedMode.value, presetId: point.id, goldCount: 0 },
    }))
    if (request !== tierRunSerial || selectedPoint.value?.id + ':' + selectedMode.value !== sourceKey) return
    cleanupOverrides()
    tierRows.value = rows
    await selectInteractionTier('manual')
  } catch (error) {
    if (request === tierRunSerial) tierError.value = error instanceof Error ? error.message : String(error)
  } finally {
    if (request === tierRunSerial) tierRunning.value = false
  }
}

// ---------------------------------------------------------------- P2 新旧场景操作台
interface WorkbenchDraftState {
  sourceId: string
  name: string
  scenario: WorkbenchScenario
}
const EMPTY_WORKBENCH_ROOM: WorkbenchRoomSelection = { boss: null, layerSource: null, layerBoss: null, periodCardIndex: null }
const workbenchSourceId = ref('')
const workbenchSourcePoint = computed(() => workbenchSourceId.value ? store.pointById(workbenchSourceId.value) : undefined)
const workbenchPointOptions = computed(() => store.points.map(point => ({
  value: point.id,
  label: `${point.label || point.id} · ${point.scene || point.poolScene ? '可 clone' : 'legacy 只读'}`,
})))
const workbenchMode = ref<'dual' | 'versionLines'>('dual')
const workbenchDraft = ref<WorkbenchDraftState | null>(null)
const workbenchCachedResult = ref<FreeCompareResult | null>(null)
const versionCachedResult = ref<FreeCompareResult | null>(null)
const versionEvaluatedScenes = ref<SeriesSpec[]>([])
const versionEvaluatedVariable = ref<WorkBenchVariable | null>(null)
const versionNicheFilter = ref<string[]>([])
const versionGroupByNiche = ref(false)
const versionRevision = ref(0)
const versionEvaluatedRevision = ref(-1)
const workbenchMetricId = ref('teamTotalDamage')
const workbenchMetricOptions = metricOptions()
const workbenchSlots = ref<number[]>([])
const workbenchSlotOptions = [
  { value: 0, label: '槽 1 / 主 C' },
  { value: 1, label: '槽 2' },
  { value: 2, label: '槽 3' },
]
const workbenchSlotNames = computed(() => workbenchSourcePoint.value ? membersOf(workbenchSourcePoint.value).map(displayName) : [])
const workbenchExecution = ref<'worker' | 'main'>('worker')
const workbenchRunning = ref(false)
const workbenchProgress = ref<{ pct: number, text: string } | null>(null)
const workbenchRunError = ref('')
const workbenchNotice = ref('')
const workbenchIoError = ref('')
const workbenchIoNotice = ref('')
const workbenchRevision = ref(0)
const workbenchEvaluatedRevision = ref(-1)
const workbenchSelection = ref<{ seriesId: string, xIndex: number } | null>(null)
const workbenchImportInput = ref<HTMLInputElement | null>(null)
const workbenchSplit = ref<TwoFactorDamageSplit | null>(null)
const workbenchSplitRunning = ref(false)
const workbenchSplitError = ref('')
let workbenchSplitSerial = 0
let workbenchRunSerial = 0
let workbenchController: AbortController | null = null

const workbenchVariable = computed(() => manualBoardVariable(workbenchSourcePoint.value ? [workbenchSourcePoint.value] : []))
const versionSchedule = computed(() => adaptVersionScenarioLines(store.versionLines))
const workbenchScenes = computed<SeriesSpec[]>(() => {
  const point = workbenchSourcePoint.value
  const draft = workbenchDraft.value
  const option = workbenchVariable.value.options[0]
  if (!point || !draft || !option) return []
  const previous = manualBoardSeriesSpec(point)
  const previousScenarioMap = previous.scenario && !('scene' in previous.scenario)
    ? previous.scenario as Record<string, WorkbenchScenario>
    : null
  const previousScenario = previousScenarioMap?.[option.id]
  if (previousScenarioMap && previousScenario && point.provenance?.roomApplied === false) {
    const withoutRoom = { ...previousScenario }
    delete withoutRoom.room
    previous.scenario = { ...previousScenarioMap, [option.id]: withoutRoom }
  }
  previous.lineStyle = 'solid'
  previous.pointShape = 'circle'
  const id = `${previous.id}:workbench-draft`
  return [
    previous,
    {
      ...previous,
      id,
      scenarioId: id,
      label: draft.name || `${point.label} · 新场景`,
      scenario: { [option.id]: draft.scenario },
      lineStyle: 'dashed',
      pointShape: 'diamond',
    },
  ]
})
const workbenchDraftSeriesId = computed(() => workbenchScenes.value[1]?.id ?? '')
const activeWorkbenchScenes = computed(() => workbenchMode.value === 'versionLines' ? versionSchedule.value.scenes : workbenchScenes.value)
const activeWorkbenchVariable = computed(() => workbenchMode.value === 'versionLines' ? versionSchedule.value.variable : workbenchVariable.value)
const activeCachedResult = computed(() => workbenchMode.value === 'versionLines' ? versionCachedResult.value : workbenchCachedResult.value)
const activeWorkbenchCachedResult = computed<FreeCompareResult | null>(() => {
  const cached = activeCachedResult.value
  if (!cached) return null
  const useVersionSnapshot = workbenchMode.value === 'versionLines' && versionEvaluatedVariable.value !== null
  return projectWorkbenchResult(
    cached,
    useVersionSnapshot ? versionEvaluatedScenes.value : activeWorkbenchScenes.value,
    useVersionSnapshot ? versionEvaluatedVariable.value! : activeWorkbenchVariable.value,
    workbenchMetricId.value,
    workbenchSlots.value.length > 0 ? workbenchSlots.value : undefined,
  )
})
const workbenchGridCost = computed(() => activeWorkbenchScenes.value.length * activeWorkbenchVariable.value.options.length)
const workbenchCost = computed(() => {
  if (workbenchMode.value !== 'versionLines') return workbenchGridCost.value
  return versionSchedule.value.lines.reduce((sum, line) =>
    sum + line.cells.filter(cell => cell.scenario !== null).length, 0)
})
const workbenchStale = computed(() => workbenchMode.value === 'versionLines'
  ? Boolean(versionCachedResult.value) && versionEvaluatedRevision.value !== versionRevision.value
  : Boolean(workbenchDraft.value) && workbenchEvaluatedRevision.value !== workbenchRevision.value)
const workbenchDisplayResult = computed<FreeCompareResult | null>(() => {
  const metricId = workbenchMetricId.value
  const slots = workbenchSlots.value.length > 0 ? workbenchSlots.value : undefined
  if (workbenchMode.value === 'versionLines') {
    const projected = activeWorkbenchCachedResult.value
    if (!projected) return null
    if (versionNicheFilter.value.length === 0) return projected
    const visibleIds = new Set(versionSchedule.value.lines
      .filter(line => versionNicheFilter.value.includes(line.niche))
      .map(line => line.id))
    const series = projected.series.filter(row => visibleIds.has(row.id))
    return {
      ...projected,
      series,
      slices: projected.slices.map(slice => ({ ...slice, series: slice.series.filter(row => visibleIds.has(row.id)) })),
    }
  }
  const point = workbenchSourcePoint.value
  if (!point) return null
  const cached = workbenchCachedResult.value
  if (cached && workbenchDraft.value && workbenchScenes.value.length > 0) {
    return projectWorkbenchResult(cached, workbenchScenes.value, workbenchVariable.value, metricId, slots)
  }
  return manualBoardResultFromPoints([point], metricId)
})
const workbenchCanExportCsv = computed(() => {
  if (!workbenchDisplayResult.value) return false
  if (workbenchMode.value !== 'versionLines') return true
  return Boolean(versionCachedResult.value)
    && versionEvaluatedRevision.value >= 0
    && !workbenchStale.value
})
const workbenchMetricDef = computed(() => metricDef(workbenchDisplayResult.value?.metricId ?? workbenchMetricId.value) ?? METRICS[0]!)
function formatWorkbenchValue(value: number): string { return formatMetric(workbenchMetricDef.value, value) }
const workbenchLegend = useSeriesFilter(() => (workbenchDisplayResult.value?.series ?? []).map(series => ({ id: series.id, name: series.label })))
const workbenchVisibleSeries = computed(() => workbenchLegend.filter(workbenchDisplayResult.value?.series ?? []))
const workbenchDeltaSeries = computed(() => {
  const result = workbenchDisplayResult.value
  if (!result) return []
  const panel = manualBoardDeltaPanels(result)[0]
  return (panel?.series ?? []).map(delta => {
    const metadata = result.series.find(series => series.id === delta.id)
    return { ...metadata, ...delta, buffTitle: metadata?.buffTitle ?? null }
  })
})
const workbenchVisibleDeltaSeries = computed(() => workbenchLegend.filter(workbenchDeltaSeries.value))
const workbenchDeclaredOnly = computed(() => {
  const result = workbenchDisplayResult.value
  if (!result) return []
  const visibleIds = new Set(result.series.map(series => series.id))
  return [...new Set(Object.entries(result.workbenchEvaluations ?? {})
    .filter(([seriesId]) => visibleIds.has(seriesId))
    .flatMap(([, rows]) => rows.flatMap(evaluation => evaluation?.declaredOnly ?? [])))]
})
const workbenchEvaluationErrors = computed(() => {
  const cached = activeCachedResult.value
  const displayed = workbenchDisplayResult.value
  if (!cached || !displayed) return []
  const visibleIds = new Set(displayed.series.map(series => series.id))
  return Object.entries(cached.workbenchErrors ?? {}).flatMap(([seriesId, rows]) => {
    if (!visibleIds.has(seriesId)) return []
    return rows.flatMap((message, xIndex) => {
      if (!message) return []
      const label = displayed.series.find(series => series.id === seriesId)?.label ?? seriesId
      return [`${label} / x=${xIndex}：${message}（N/A，不补 0）`]
    })
  })
})

function markWorkbenchEdited(scenario: WorkbenchScenario): void {
  const draft = workbenchDraft.value
  if (!draft) return
  workbenchDraft.value = { ...draft, scenario }
  workbenchRevision.value += 1
  workbenchSplitSerial += 1
  workbenchSplit.value = null
  workbenchSplitError.value = ''
  workbenchSelection.value = null
  workbenchRunError.value = ''
  workbenchNotice.value = ''
}
const workbenchRoom = computed<WorkbenchRoomSelection>({
  get: () => workbenchDraft.value?.scenario.room ?? EMPTY_WORKBENCH_ROOM,
  set: room => { if (workbenchDraft.value) markWorkbenchEdited(withManualBoardRoom(workbenchDraft.value.scenario, room)) },
})
const workbenchName = computed({
  get: () => workbenchDraft.value?.name ?? '',
  set: name => { if (workbenchDraft.value) workbenchDraft.value = { ...workbenchDraft.value, name } },
})
const workbenchCodes = computed<Partial<Record<number, WorkbenchSetupCode>>>({
  get: () => workbenchDraft.value?.scenario.slotCodes ?? {},
  set: slotCodes => {
    const draft = workbenchDraft.value
    if (draft) markWorkbenchEdited({ ...draft.scenario, slotCodes: cloneConfigState(slotCodes) })
  },
})
const workbenchOverrides = computed<PointOverride[]>({
  get: () => [...(workbenchDraft.value?.scenario.overrides ?? [])],
  set: overrides => {
    const draft = workbenchDraft.value
    if (draft) markWorkbenchEdited({ ...draft.scenario, overrides: cloneConfigState(overrides) })
  },
})
function cloneWorkbench(): void {
  const point = workbenchSourcePoint.value
  if (!point) return
  const scenario = cloneManualBoardScenario(point)
  if (!scenario) {
    workbenchNotice.value = 'legacy 无 scene：只能只读，不能 clone。'
    return
  }
  cancelWorkbench()
  workbenchDraft.value = { sourceId: point.id, name: `${point.label || point.id} · 新场景`, scenario }
  workbenchCachedResult.value = null
  workbenchRevision.value += 1
  workbenchEvaluatedRevision.value = -1
  workbenchSelection.value = null
  workbenchRunError.value = ''
  workbenchNotice.value = '已深拷旧场景；默认三槽 01，可点「全 21」只改新场景。'
}
async function runWorkbench(): Promise<void> {
  const mode = workbenchMode.value
  const draft = workbenchDraft.value
  if ((mode === 'dual' && !draft) || activeWorkbenchScenes.value.length === 0 || workbenchCost.value === 0 || workbenchRunning.value) return
  const serial = ++workbenchRunSerial
  const controller = new AbortController()
  workbenchController = controller
  const revision = mode === 'versionLines' ? versionRevision.value : workbenchRevision.value
  const scenes = cloneConfigState(activeWorkbenchScenes.value)
  const variable = cloneConfigState(activeWorkbenchVariable.value)
  const metricId = workbenchMetricId.value
  const slots = workbenchSlots.value.length > 0 ? [...workbenchSlots.value] : undefined
  workbenchRunning.value = true
  workbenchProgress.value = { pct: 0, text: '加载 Boss 房间目录…' }
  workbenchRunError.value = ''
  workbenchNotice.value = ''
  try {
    await catalogStore.loadBossPresets()
    if (serial !== workbenchRunSerial || controller.signal.aborted) return
    const result = await runWorkbenchComparison({
      scenes,
      variable,
      metricId,
      ...(slots ? { slots } : {}),
      preferWorker: workbenchExecution.value === 'worker',
      signal: controller.signal,
      onProgress: progress => {
        if (serial === workbenchRunSerial) workbenchProgress.value = { pct: progress.pct, text: progress.text }
      },
    })
    if (serial !== workbenchRunSerial || controller.signal.aborted) return
    if (mode === 'versionLines') {
      versionEvaluatedScenes.value = cloneConfigState(scenes)
      versionEvaluatedVariable.value = cloneConfigState(variable)
      versionCachedResult.value = result
      versionEvaluatedRevision.value = revision
      workbenchSelection.value = null
      workbenchNotice.value = '完整求值已返回；21Y、图例与生态位筛选均为纯投影。'
    } else {
      workbenchCachedResult.value = result
      workbenchSplitSerial += 1
      workbenchSplitRunning.value = false
      workbenchSplit.value = null
      workbenchSplitError.value = ''
      workbenchEvaluatedRevision.value = revision
      workbenchSelection.value = { seriesId: scenes[1]?.id ?? '', xIndex: 0 }
      workbenchNotice.value = '完整求值已返回；21Y、图例与 delta 均为纯投影。'
    }
  } catch (error) {
    if (serial !== workbenchRunSerial || controller.signal.aborted) return
    workbenchRunError.value = error instanceof Error ? error.message : String(error)
  } finally {
    if (serial === workbenchRunSerial) {
      workbenchRunning.value = false
      workbenchProgress.value = null
      workbenchController = null
    }
  }
}
function cancelWorkbench(): void {
  workbenchRunSerial += 1
  workbenchController?.abort()
  workbenchController = null
  if (workbenchRunning.value) workbenchNotice.value = '已取消；本次部分结果未发布，已有有效读数保留。'
  workbenchRunning.value = false
  workbenchProgress.value = null
}
function markVersionLinesChanged(): void {
  cancelWorkbench()
  versionRevision.value += 1
  workbenchSelection.value = null
  workbenchRunError.value = ''
  workbenchNotice.value = '持续线配置已持久化；旧读数仅作 stale 参考，请重新运行完整对比。'
}
watch(workbenchMode, () => {
  cancelWorkbench()
  workbenchSelection.value = null
  workbenchRunError.value = ''
  workbenchNotice.value = ''
})
function selectWorkbenchCell(seriesId: string, xIndex: number): void {
  workbenchSelection.value = { seriesId, xIndex }
  workbenchRunError.value = ''
}
const workbenchSelectedEvaluation = computed(() => {
  const selection = workbenchSelection.value
  const result = workbenchDisplayResult.value
  return selection && result ? workbenchCellAt(result, selection.seriesId, selection.xIndex)?.evaluation ?? null : null
})
const workbenchCanSave = computed(() => {
  const selection = workbenchSelection.value
  return Boolean(workbenchMode.value === 'dual' && selection && !workbenchRunning.value && workbenchCellForSave(
    workbenchCachedResult.value,
    selection.seriesId,
    selection.xIndex,
    workbenchDraftSeriesId.value,
    workbenchStale.value,
  ))
})
function saveWorkbenchSelection(): void {
  const selection = workbenchSelection.value
  const draft = workbenchDraft.value
  if (!selection || !draft) return
  const saved = saveManualBoardDerivedCell(
    store,
    draft.sourceId,
    workbenchCachedResult.value,
    selection.seriesId,
    selection.xIndex,
    workbenchDraftSeriesId.value,
    workbenchStale.value,
    draft.name,
  ) as { id?: string } | null
  if (!saved) {
    workbenchRunError.value = '只有新场景在当前 revision 下完整、有效且无覆盖缺口的求值单元才能保存。'
    return
  }
  workbenchNotice.value = `已另存新副本${saved.id ? `：${saved.id}` : ''}；旧点未修改。`
}
function splitInput(cell: EvaluateWorkbenchPointResult): Omit<EvaluateWorkbenchPointInput, 'analysis'> {
  return {
    scene: cloneConfigState(cell.scene),
    ...(cell.provenance.roomApplied !== false ? { room: cloneConfigState(cell.provenance.room) } : {}),
    slotCodes: cloneConfigState(cell.provenance.slotCodes),
    overrides: cloneConfigState(cell.provenance.overrides),
    sceneSource: cell.provenance.sceneSource,
    ...(cell.provenance.origin ? { origin: cloneConfigState(cell.provenance.origin) } : {}),
    engineInstanceId: cell.provenance.engineInstanceId,
  }
}
async function runWorkbenchSplit(): Promise<void> {
  const cached = workbenchCachedResult.value
  const previousId = workbenchScenes.value[0]?.id
  const nextId = workbenchScenes.value[1]?.id
  if (!cached || !previousId || !nextId || workbenchStale.value || workbenchSplitRunning.value) return
  const before = workbenchCellAt(cached, previousId, 0)
  const after = workbenchCellAt(cached, nextId, 0)
  if (!before || !after) {
    workbenchSplitError.value = '新旧同 x 都有完整求值单元后才能分解；缺失保持 N/A。'
    return
  }
  const serial = ++workbenchSplitSerial
  workbenchSplitRunning.value = true
  workbenchSplit.value = null
  workbenchSplitError.value = ''
  try {
    const split = await runWorkbenchTwoFactorSplit({
      before: splitInput(before),
      after: splitInput(after),
      metricId: workbenchMetricId.value,
      ...(workbenchSlots.value.length > 0 ? { slots: [...workbenchSlots.value] } : {}),
    })
    if (serial === workbenchSplitSerial) workbenchSplit.value = split
  } catch (error) {
    if (serial === workbenchSplitSerial) workbenchSplitError.value = error instanceof Error ? error.message : String(error)
  } finally {
    if (serial === workbenchSplitSerial) workbenchSplitRunning.value = false
  }
}
watch([workbenchRevision, workbenchMetricId, workbenchSlots], () => {
  workbenchSplitSerial += 1
  workbenchSplitRunning.value = false
  workbenchSplit.value = null
  workbenchSplitError.value = ''
})
const workbenchSplitReason = computed(() => {
  const split = workbenchSplit.value
  if (split) return split.reason ?? (split.eligible ? '同帧四格已闭合；φA/φO 各摊 I/2' : 'N/A')
  return workbenchStale.value ? 'stale：先重新完成有效求值' : '尚未计算；不伪造 A0/O0/I'
})

function openWorkbenchImport(): void { workbenchImportInput.value?.click() }
function downloadWorkbenchText(text: string, filename: string, type: string): void {
  const url = URL.createObjectURL(new Blob([text], { type }))
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
  URL.revokeObjectURL(url)
}
function exportWorkbenchBoard(): void {
  workbenchIoError.value = ''
  workbenchIoNotice.value = ''
  try {
    downloadWorkbenchText(store.exportBoard(), 'zzz-manual-board.json', 'application/json;charset=utf-8')
    workbenchIoNotice.value = '记录 JSON 已导出。'
  } catch (error) { workbenchIoError.value = error instanceof Error ? error.message : String(error) }
}
function exportWorkbenchCsv(): void {
  workbenchIoError.value = ''
  workbenchIoNotice.value = ''
  try {
    const versionMode = workbenchMode.value === 'versionLines'
    if (versionMode && (!versionCachedResult.value || versionEvaluatedRevision.value < 0 || workbenchStale.value)) {
      workbenchIoError.value = '版本持续线尚未完成当前配置的有效求值，不能导出 CSV。'
      return
    }
    const result = workbenchDisplayResult.value
    if (!result) return
    downloadWorkbenchText(
      datasetCsv(manualBoardDataset(result)),
      versionMode ? 'zzz-version-scenario-lines.csv' : 'zzz-manual-workbench.csv',
      'text/csv;charset=utf-8',
    )
    workbenchIoNotice.value = versionMode ? '版本持续线长表 CSV 已导出（null 保持空值）。' : '双图共用长表 CSV 已导出（null 保持空值）。'
  } catch (error) { workbenchIoError.value = error instanceof Error ? error.message : String(error) }
}
async function importWorkbenchBoard(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  if (!file) return
  workbenchIoError.value = ''
  workbenchIoNotice.value = ''
  try {
    const result = store.importBoard(await file.text())
    workbenchIoNotice.value = `已原子导入 ${result.count} 个点；坏文件不会部分写入。`
  } catch (error) {
    workbenchIoError.value = `导入失败：${error instanceof Error ? error.message : String(error)}`
  } finally { input.value = '' }
}

watch(() => store.points.map(point => point.id), () => {
  if (workbenchSourceId.value && store.pointById(workbenchSourceId.value)) return
  workbenchSourceId.value = store.points.find(point => point.scene || point.poolScene)?.id ?? store.points[0]?.id ?? ''
}, { immediate: true })
watch(workbenchSourceId, () => {
  cancelWorkbench()
  workbenchDraft.value = null
  workbenchCachedResult.value = null
  workbenchSelection.value = null
  workbenchRevision.value += 1
  workbenchEvaluatedRevision.value = -1
  workbenchRunError.value = ''
  workbenchNotice.value = ''
})

/** 唯一显式移交：优先送随点轴；无轴点送池现场，工坊从空白草稿捏轴。 */
function sendSelectedToAxisWorkshop() {
  const point = selectedPoint.value
  if (!point) return
  const scene = point.stunProfile?.axisPreset ? pointAxisSceneOf(point) : pointPoolSceneOf(point)
  if (!scene) return
  store.workshopSourceId = point.id
  restoreStateDelta(configStore, scene.base, scene.delta)
  uiStore.activeTab = 'stunAxis'
}

onBeforeUnmount(() => {
  tierRunSerial += 1
  cancelWorkbench()
  workbenchSplitSerial += 1
  cleanupOverrides()
  selectedPool.clear()
})

const selectedCover = computed(() => {
  const p = selectedPoint.value
  if (!p) return undefined
  const coverId = coveredPointIds(store.points, axis).get(p.id)
  return coverId ? store.pointById(coverId) : undefined
})

</script>

<style scoped>
.mb-page {
  display: flex;
  flex-direction: column;
  gap: 12px;
  max-width: 1320px;
}
.muted {
  color: var(--fg-3);
  font-size: 12px;
}
.mb-tools {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
  margin-bottom: 6px;
}
.mb-tools-left {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}
.mb-tools-right {
  display: flex;
  align-items: center;
  gap: 10px;
}
.mb-source {
  font-size: 11px;
  color: var(--fg-3);
  border: 1px solid var(--line);
  border-radius: var(--radius-sm);
  padding: 0 6px;
}
.mb-kill-bar {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 8px;
  padding: 6px 8px;
  border: 1px solid var(--line);
  border-radius: var(--radius-sm);
  background: var(--fill-hover);
}
.mb-kill-label {
  font-size: 12px;
  color: var(--app-text);
  font-weight: 600;
}
.mb-kill-unit {
  font-size: 12px;
  color: var(--fg-3);
}
.mb-chart-wrap {
  overflow-x: auto;
}
.mb-chart {
  width: 100%;
  min-width: 900px;
  height: auto;
  display: block;
  user-select: none;
}
.mb-band {
  fill: var(--fill-hover);
}
.mb-band-label {
  fill: var(--fg-3);
  font-size: 10px;
}
.mb-tick {
  stroke: var(--line);
  stroke-width: 1;
}
.mb-line {
  stroke-width: 2;
  stroke-linejoin: round;
  stroke-linecap: round;
  opacity: 0.9;
}
.mb-dot {
  stroke: var(--app-bg);
  stroke-width: 1;
  cursor: pointer;
}
.mb-point:hover .mb-dot {
  stroke: var(--app-text-solid);
  stroke-width: 1.5;
}
.mb-selected-ring {
  fill: none;
  stroke: var(--app-accent-gold);
  stroke-width: 1.5;
}
/* 被覆盖：空心虚线环 —— 读数留着，但一眼看得出它已被左上角那个点证明过 */
.mb-covered-ring {
  fill: none;
  stroke: var(--c-warning);
  stroke-width: 1;
  stroke-dasharray: 2 2;
  opacity: 0.85;
}
/* 选中点的「支配区域」：向右+向下的虚线 + 右下淡白填充（用户 2026-11-29 口径） */
.mb-cover-fill {
  fill: var(--app-text-solid);
  fill-opacity: 0.06;
  pointer-events: none;
}
.mb-cover-line {
  stroke: var(--app-text-solid);
  stroke-opacity: 0.28;
  stroke-width: 1;
  stroke-dasharray: 4 3;
  pointer-events: none;
}
.mb-cover-label {
  fill: var(--fg-3);
  font-size: 10px;
  pointer-events: none;
}
.mb-cover-hint {
  color: var(--c-warning);
  font-size: 12px;
}
/* 斩杀线：一条横贯绘图区的虚线 + 数字 */
.mb-kill-line {
  stroke: var(--c-info);
  stroke-width: 1.4;
  stroke-dasharray: 6 4;
  opacity: 0.9;
}
.mb-kill-text {
  fill: var(--c-info);
  font-size: 10px;
}
.mb-kill-ring {
  fill: none;
  stroke: var(--c-info);
  stroke-width: 1.2;
  opacity: 0.9;
}
/* 三人小头像：圆形描边跟随主题 */
.mb-avatar-img {
  pointer-events: none;
}
.mb-avatar-ring {
  fill: none;
  stroke: var(--app-panel);
  stroke-width: 1;
}
.mb-avatar-text {
  fill: var(--app-bg);
  font-size: 8px;
  font-weight: 700;
  pointer-events: none;
}
.mb-empty {
  padding: 28px 8px;
  color: var(--app-text);
  font-size: 13px;
  line-height: 1.9;
}
.mb-unknown {
  margin-top: 8px;
  color: var(--c-warning);
  font-size: 12px;
  line-height: 1.7;
}
.mb-mods,
.mb-covers {
  margin-top: 10px;
  border-top: 1px solid var(--line);
  padding-top: 8px;
}
.mb-mods-title {
  font-size: 12px;
  color: var(--app-text);
  font-weight: 600;
  margin-bottom: 4px;
}
.mb-mod,
.mb-cover-row {
  display: flex;
  align-items: baseline;
  gap: 8px;
  font-size: 12px;
  color: var(--app-text);
  padding: 2px 0;
  flex-wrap: wrap;
}
.mb-mod-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  flex: 0 0 auto;
  transform: translateY(-1px);
}
.mb-mod-base {
  color: var(--fg-3);
}
.mb-mod-lines {
  color: var(--fg-2);
}
.mb-main-cell {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.mb-detail {
  display: flex;
  gap: 32px;
  flex-wrap: wrap;
}
.mb-detail-col {
  min-width: 260px;
  flex: 1;
  font-size: 12px;
  line-height: 1.9;
}
.mb-sub-title {
  font-size: 12px;
  color: var(--app-text);
  font-weight: 600;
}
.mb-diff-row {
  color: var(--fg-2);
  font-size: 12px;
}
.mb-param-line {
  font-size: 12px;
}

.mb-modebar {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
  margin: 12px 0 10px;
  padding: 9px 10px;
  border: 1px solid var(--app-border);
  border-radius: var(--radius-sm);
  background: var(--app-inset);
}
.mb-replay-check {
  padding: 7px 10px;
  color: var(--fg-2);
  background: var(--app-inset);
  border-radius: var(--radius-sm);
  font-size: 12px;
  line-height: 1.7;
}
.mb-axis-provenance {
  margin: 7px 0;
  overflow-wrap: anywhere;
}
.mb-axis-blocks {
  margin-top: 9px;
  border: 1px solid var(--app-border);
  border-radius: var(--radius-sm);
  background: var(--app-panel);
}
.mb-axis-blocks > summary {
  padding: 8px 10px;
  color: var(--app-text);
  cursor: pointer;
  font-size: 12px;
  font-weight: 600;
}
.mb-axis-table-wrap { overflow-x: auto; }
.mb-axis-table {
  width: 100%;
  min-width: 980px;
  border-collapse: collapse;
  font-size: 11px;
}
.mb-axis-table th,
.mb-axis-table td {
  padding: 5px 7px;
  border-top: 1px solid var(--app-border);
  text-align: left;
  white-space: nowrap;
}
.mb-axis-table th { color: var(--fg-3); font-weight: 500; }
.mb-axis-table td:nth-child(4) { min-width: 210px; }
.mb-axis-table td:last-child { white-space: normal; min-width: 190px; }
.mb-axis-block-skipped td { color: var(--c-error-strong); background: var(--c-error-soft); }
.mb-axis-block-partial td { color: var(--c-warning-strong); background: var(--c-warning-soft); }
.mb-axis-block-zero td { color: var(--fg-3); }
.mb-axis-block-missing td { color: var(--c-warning-strong); }
.mb-pool-state,
.mb-pool-error,
.mb-pool-summary {
  margin-top: 8px;
  padding: 8px 10px;
  border-top: 1px solid var(--line);
  font-size: 12px;
  line-height: 1.7;
}
.mb-pool-error,
.mb-axis-reason {
  color: var(--c-warning);
}
.mb-axis-detail {
  margin-top: 8px;
  padding: 8px 0;
  border-top: 1px solid var(--line);
  line-height: 1.7;
}
.mb-axis-title {
  color: var(--app-text);
  font-size: 13px;
}
.mb-axis-skips {
  margin-top: 6px;
  color: var(--fg-2);
  font-size: 12px;
}
.mb-axis-skip-tag {
  display: inline;
  margin-right: 6px;
}
.mb-axis-list {
  display: grid;
  gap: 2px;
  margin-top: 8px;
}
.mb-axis-row {
  display: grid;
  grid-template-columns: 70px minmax(120px, 1fr) minmax(160px, auto);
  align-items: baseline;
  gap: 8px;
  padding: 3px 0;
  border-bottom: 1px solid var(--line);
  font-size: 12px;
}
.mb-axis-slot {
  color: var(--fg-3);
}
.mb-axis-move {
  min-width: 0;
  overflow-wrap: anywhere;
}
.mb-axis-count,
.mb-axis-reason {
  text-align: right;
  overflow-wrap: anywhere;
}
.mb-axis-empty {
  margin-top: 8px;
}
@media (max-width: 640px) {
  .mb-axis-row {
    grid-template-columns: 58px minmax(0, 1fr);
    gap: 4px 8px;
  }
  .mb-axis-count,
  .mb-axis-reason {
    grid-column: 2;
    text-align: left;
  }
}

/* P2 操作台：双图只复用通用 SVG，不在本页新增图形算法。 */
.wb-io-actions, .wb-modebar, .wb-sourcebar, .wb-runbar, .wb-savebar, .wb-result-meta { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.wb-modebar { margin-bottom: 10px; }
.wb-file-input { display: none; }
.wb-sourcebar { margin-bottom: 10px; }
.wb-sourcebar label { display: grid; gap: 4px; flex: 1 1 340px; color: var(--fg-2); font-size: 11px; }
.wb-editor-grid { display: grid; gap: 10px; }
.wb-editor-section { min-width: 0; padding: 9px; border: 1px solid var(--app-border); border-radius: var(--radius-sm); background: var(--app-panel); }
.wb-editor-section h3, .wb-chart-grid h3 { margin: 0 0 8px; color: var(--app-text-solid); font-size: 13px; }
.wb-runbar { margin-top: 10px; padding: 8px; border: 1px solid var(--app-border); border-radius: var(--radius-sm); background: var(--app-inset); }
.wb-runbar label { display: grid; gap: 4px; min-width: 180px; color: var(--fg-2); font-size: 11px; }
.wb-cost { flex: 1 1 260px; color: var(--fg-3); font-size: 11px; line-height: 1.5; }
.wb-progress { display: flex; align-items: center; gap: 8px; margin-top: 8px; color: var(--fg-2); font-size: 12px; }
.wb-progress progress { width: min(360px, 60%); accent-color: var(--app-primary); }
.wb-result-meta { margin-top: 10px; color: var(--fg-3); font-size: 11px; }
.wb-stale, .wb-legacy { color: var(--c-warning-strong); font-size: 11px; }
.wb-error { margin-top: 7px; padding: 7px 9px; border-radius: var(--radius-sm); color: var(--c-danger-strong); background: var(--c-danger-soft); font-size: 12px; overflow-wrap: anywhere; }
.wb-notice { margin-top: 7px; color: var(--c-success-strong); font-size: 12px; }
.wb-environments { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 7px; margin: 7px 0; }
.wb-environments > div { min-width: 0; padding: 7px 9px; border: 1px solid var(--app-border); border-radius: var(--radius-sm); color: var(--fg-3); font-size: 11px; line-height: 1.55; overflow-wrap: anywhere; }
.wb-environments b { display: block; color: var(--app-text); }
.wb-declared { display: grid; gap: 3px; margin: 7px 0; padding: 7px 9px; border: 1px solid var(--c-warning); border-radius: var(--radius-sm); color: var(--c-warning-strong); background: var(--c-warning-soft); font-size: 11px; overflow-wrap: anywhere; }
.wb-chart-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; }
.wb-chart-grid > section { min-width: 0; padding: 8px; border: 1px solid var(--app-border); border-radius: var(--radius-sm); }
.wb-chart-grid.wb-version-chart { grid-template-columns: minmax(0, 1fr); }
.wb-split-actions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin-top: 8px; color: var(--fg-3); font-size: 11px; }
.wb-savebar { justify-content: space-between; margin: 9px 0; padding: 8px; background: var(--app-inset); border-radius: var(--radius-sm); color: var(--fg-2); font-size: 11px; }
.wb-savebar > span { overflow-wrap: anywhere; }
.wb-empty { padding: 16px 4px; color: var(--fg-3); font-size: 12px; }
@media (max-width: 1100px) { .wb-chart-grid, .wb-environments { grid-template-columns: 1fr; } }
</style>
