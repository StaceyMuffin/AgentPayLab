---
name: "AgentPay Lab"
description: "中文支付可靠性实验控制台的已实现视觉系统。"
colors:
  forest: "#153e35"
  forest-dark: "#103027"
  green: "#28634e"
  lime: "#d7e7a9"
  ground: "#f4f5ee"
  paper: "#fffef9"
  sage: "#e8eee2"
  sage-strong: "#d5dfcc"
  ink: "#21372e"
  muted: "#5f6c61"
  line: "#dce2d5"
  orange: "#a8502b"
  orange-wash: "#f8eade"
  blue: "#416a85"
  blue-wash: "#e9f0f4"
  red: "#a13e32"
  red-wash: "#f8eae5"
  focus: "#a2b85c"
  field-border: "#ced7c7"
  primary-hover: "#245c49"
  primary-active: "#0f2c25"
  nav-text: "#c8d7c7"
  nav-hover: "#224b40"
  budget-surface: "#f5f7ee"
  budget-reserved: "#b3bf64"
  budget-available: "#dfe7d5"
typography:
  display:
    fontFamily: "Manrope,\"PingFang SC\",\"Hiragino Sans GB\",\"Microsoft YaHei\",sans-serif"
    fontSize: "30px"
    fontWeight: 600
    lineHeight: 1.35
    letterSpacing: "-.03em"
  headline:
    fontFamily: "Manrope,\"PingFang SC\",\"Hiragino Sans GB\",\"Microsoft YaHei\",sans-serif"
    fontSize: "16px"
    fontWeight: 700
    lineHeight: 1.65
    letterSpacing: "-.015em"
  body:
    fontFamily: "Manrope,\"PingFang SC\",\"Hiragino Sans GB\",\"Microsoft YaHei\",sans-serif"
    fontSize: "14px"
    fontWeight: 400
    lineHeight: 1.65
  label:
    fontFamily: "Manrope,\"PingFang SC\",\"Hiragino Sans GB\",\"Microsoft YaHei\",sans-serif"
    fontSize: "12px"
    fontWeight: 600
  button:
    fontFamily: "Manrope,\"PingFang SC\",\"Hiragino Sans GB\",\"Microsoft YaHei\",sans-serif"
    fontSize: "12px"
    fontWeight: 600
    lineHeight: 1.4
  budget-value:
    fontFamily: "Manrope,\"PingFang SC\",\"Hiragino Sans GB\",\"Microsoft YaHei\",sans-serif"
    fontSize: "22px"
    fontWeight: 600
    lineHeight: 1.2
    letterSpacing: "-.04em"
  code:
    fontFamily: "ui-monospace,SFMono-Regular,Consolas,monospace"
    fontSize: "12px"
rounded:
  strip: "3px"
  chip: "5px"
  field: "6px"
  control: "7px"
  panel: "14px"
spacing:
  "4": "4px"
  "6": "6px"
  "8": "8px"
  "10": "10px"
  "12": "12px"
  "16": "16px"
  "18": "18px"
  "20": "20px"
  "22": "22px"
  "23": "23px"
  "24": "24px"
  "38": "38px"
components:
  button-primary:
    backgroundColor: "{colors.forest}"
    textColor: "{colors.paper}"
    typography: "{typography.button}"
    rounded: "{rounded.control}"
    padding: "10px 17px"
  button-primary-hover:
    backgroundColor: "{colors.primary-hover}"
  button-primary-active:
    backgroundColor: "{colors.primary-active}"
  button-secondary:
    backgroundColor: "{colors.paper}"
    textColor: "{colors.ink}"
    typography: "{typography.button}"
    rounded: "{rounded.control}"
    padding: "10px 17px"
  button-danger:
    backgroundColor: "{colors.red-wash}"
    textColor: "{colors.red}"
    typography: "{typography.button}"
    rounded: "{rounded.control}"
    padding: "10px 17px"
  button-text:
    textColor: "{colors.muted}"
    typography: "{typography.button}"
    rounded: "{rounded.control}"
    padding: "10px 5px"
  input:
    backgroundColor: "{colors.paper}"
    textColor: "{colors.ink}"
    rounded: "{rounded.field}"
    padding: "10px 11px"
    width: "100%"
  navigation-active:
    backgroundColor: "{colors.lime}"
    textColor: "{colors.forest-dark}"
    rounded: "{rounded.control}"
    padding: "11px 14px"
  status-chip:
    backgroundColor: "{colors.sage}"
    textColor: "{colors.green}"
    rounded: "{rounded.chip}"
    padding: "5px 8px"
  composer-panel:
    backgroundColor: "{colors.paper}"
    textColor: "{colors.ink}"
    rounded: "{rounded.panel}"
    padding: "22px"
  budget-strip:
    backgroundColor: "{colors.budget-available}"
    rounded: "{rounded.strip}"
    height: "13px"
  comparison-table:
    textColor: "{colors.ink}"
    width: "100%"
---

# Design System: AgentPay Lab

## Overview

**Creative North Star: "研究年鉴式实验台"**

以研究年鉴的克制排版组织可操作的中文实验控制台：森林绿导航、暖象牙工作面、鼠尾草色分区，以及清楚的表格和数值层级。视觉优先服务课堂演示中的预算、事件和付款记录阅读。

本文件从 public/styles.css、public/index.html 与 public/app.js 提取已实现选择；它是实现基线，不代表用户批准了一套品牌规范。产品事实见上级 PRODUCT.md，方向依据见 DIRECTION.md。

**Key Characteristics:**

- 暖色浅底、深绿锚点和低饱和语义色。
- 紧凑但可读的中文标签与等宽数字。
- 预算分段条与文本金额共同表达状态。
- 桌面并排操作，窄屏按任务顺序堆叠。

## Colors

森林绿与暖象牙建立稳定的工作环境，浅鼠尾草分隔内容；橙、蓝、绿承担明确的策略或状态含义。上方 frontmatter 是规范值，CSS 中同名变量是实现来源。

- **Primary — forest / forest-dark / green:** 导航、主要操作、已确认预算与完整控制器；lime 标记桌面当前导航。
- **Secondary — orange / orange-wash:** 逐次付款基线、预算超支与需注意的部分完成；blue / blue-wash 表达幂等策略与信息事件。
- **State — red / red-wash:** 失败、错误与撤销动作。运行中状态另使用现有低饱和金色，不能与成功混淆。
- **Neutral — ground / paper / sage / sage-strong:** 页面、面板与轻分区；ink、muted、line 分别承担正文、辅助说明和边界。
- **Budget — budget-reserved / budget-available:** 预留与可用额度，始终与绿色已确认部分和文本图例配套。

## Typography

Manrope 使用本地 400 / 500 / 600 / 700 字重；中文依次回落到 PingFang SC、Hiragino Sans GB、Microsoft YaHei。代码与请求标识采用系统等宽字族。

页面标题使用 display，分区标题使用 headline；正文基线为 body，表格、提示和按钮使用紧凑标签层级。金额、次数和时间使用等宽数字，段落通常不超过 74ch。所有界面文字（包括展开的事件 JSON）下限为 12px。

标题在 980px 以下缩至 25px，在 600px 以下为 24px / 1.5；手机输入为 13px，桌面输入为 12px。预算主数值随断点在 19–23px 调整，优先保持金额与单位完整。

## Layout

桌面是 228px 粘性导航加弹性主区，主区左右内边距 38px。工作区将 260–320px 设置表单与观察区并排，间距 24px；大屏 1600px 起主内容最大宽 1420px、表单 350px。1180px 与 980px 断点逐步收紧侧栏和间距。

820px 以下表单与观察区垂直排列，中间尺寸保留表单双列字段。600px 以下导航置顶，表单单列，主区左右留 18px；390px 手机沿用此布局。流程提示变成两列，指标变成两列，策略说明单列。历史通过移动端入口展开，桌面历史可独立纵向滚动。

观察区内容使用有界纵向滚动。比较表在较窄布局保留 650px 最小宽度及横向滚动；其焦点区域支持左右方向键、Home、End。仅在实际溢出时显示滚动提示，不扩大整页宽度。

## Elevation & Depth

常驻面板采用浅色层次和单像素边界，不使用悬浮阴影。唯一常规浮层是底部 toast，阴影为 `0 8px 25px #00000020`。事件节点周围的 paper 色环只是隔开时间线，不表示卡片抬升。焦点以清楚的 3px 外轮廓呈现；比较表区域另用 2px 内侧森林绿轮廓。

## Shapes

面板使用圆润而不过度胶囊化的 panel 圆角；按钮与导航用 control，字段用 field，状态标签用 chip。预算轨道和柱图采用小幅 strip 圆角，边框保持细而连续。圆点仅用于状态、节点和图例。图标是简洁描边 SVG，不引入装饰图片。

## Components

- **Buttons:** 主要按钮森林绿底、象牙白字；次要按钮浅底带边框；危险按钮浅红底。常规最小高度 41px，主运行按钮 45px，小按钮 33px。悬停改变底色，禁用降低不透明度并禁止操作；键盘焦点保持可见。
- **Inputs:** 象牙底、细灰绿边框；悬停加深边框，聚焦变绿。桌面最小高度 39px、手机 42px。说明置于字段下方，错误使用红色文字和浅红背景。
- **Navigation:** 桌面当前项为 lime 色块；手机当前项与页面浅底相接。历史条目使用独立选中边框，导航标签和图标共同提供定位。
- **Chips:** 文字加小圆点，成功或普通为绿色，运行中金色，失败红色，部分完成与撤销橙色。状态不能仅靠颜色辨识。
- **Panels and tabs:** 设置与观察面板共用 paper、line 和 panel 圆角。标签页用底部绿色短线表示当前项，观察内容独立滚动。
- **Budget strip:** 13px 分段轨道显示已确认、预留和可用；上方给出总支出 / 授权预算，下方保留三项金额。超支将确认段切为橙色并显示文字警示。宽度按真实数据变化，过渡为 650ms；柱图为 600ms，二者均用 `cubic-bezier(.16,1,.3,1)`。
- **Comparison table:** 策略色与柱图一致；使用语义表头、对齐数字、细行分隔和任务记录入口。滚动容器是带名称的键盘区域，溢出提示与宽度同步。
- **Feedback:** 错误靠近其操作，通知沿用浅色语义面；toast 位于底部。`prefers-reduced-motion: reduce` 关闭过渡、动画与平滑滚动。

## Do's and Don'ts

### Do:

- Do 保持基线橙、幂等蓝、完整控制器绿的策略映射，并保留文字标签。
- Do 保持主要界面文字至少 12px；金额、次数与时间使用 tabular-nums。
- Do 以真实支出、预留和可用金额驱动预算条，并同步文本与可访问名称。
- Do 保留窄屏横向表格滚动、溢出提示、键盘操作和焦点边框。

### Don't:

- Don’t 用色彩替代状态名称、单位或运行方式说明。
- Don’t 给常驻面板加装饰性投影，或把暂态 toast 的阴影扩散到整个界面。
- Don’t 为窄屏压缩表格内容或移除任务历史入口。
- Don’t 把此处的实现隐喻描述为用户已确认的品牌偏好。
