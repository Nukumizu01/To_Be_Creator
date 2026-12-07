/**
 * 产品能力 / 操作问题的确定性回答。
 *
 * 这些问题不需要走 intake（抽视频字段），也不应该消耗 LLM 调用；
 * 直接返回一段准确的产品说明，然后由 discuss 继续引导创作。
 */

const CAPABILITY_PATTERN =
  /(有什么工具|有什么功能|能做什么|能干什么|会做什么|可以做什么|你是谁|介绍一下自己|怎么用|如何使用|支持什么)/u;
const DOWNLOAD_PATTERN = /(怎么下载|如何下载|下载成片|导出成片|导出视频)/u;
const DELETE_PATTERN = /(怎么删除|如何删除|删除项目|删掉项目)/u;
const CREATE_PATTERN = /(怎么新建|如何新建|新建项目|创建项目|怎么开始|如何开始)/u;

const META_START =
  /^(你|您|怎么|如何|怎样|为什么|能不能|可以|请|我想|想问|问一下|这个项目|系统|平台)/u;

/** 只把“短的、面向产品本身的问题”当元问题，避免把创作主题误判成操作咨询。 */
function isMetaQuestion(text: string): boolean {
  const trimmed = text.trim();
  if (trimmed.length === 0 || trimmed.length > 40) return false;
  return META_START.test(trimmed) || trimmed.length <= 12;
}

export function answerProductQuestion(text: string): string | null {
  if (!isMetaQuestion(text)) return null;

  if (DELETE_PATTERN.test(text)) {
    return "删除项目：到「项目」页，把鼠标移到项目卡片右上角，点垃圾桶并确认。正在渲染的项目会等渲染结束后才能删；目前只删会话记录，不清理已生成的 mp4 文件。";
  }
  if (DOWNLOAD_PATTERN.test(text)) {
    return "下载成片：出片后对话下方会出现「成片」区域，点「下载成片」保存 mp4；「下载封面」会从视频首帧截一张 PNG。";
  }
  if (CREATE_PATTERN.test(text)) {
    return "新建项目：到「项目」页点「新建项目」或「新建空白项目」，进入对话后发第一条消息就会创建。";
  }
  if (CAPABILITY_PATTERN.test(text)) {
    return "我可以先和你讨论需求，再列大纲、写旁白、配音、对齐字幕、排分镜，最后渲染成片；完成后可以预览、下载 mp4 和封面。想开始的话，告诉我主题就行。";
  }
  return null;
}
