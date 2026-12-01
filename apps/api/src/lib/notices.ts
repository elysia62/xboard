import { noticeTags } from "@xboard/contracts";

export const noticeColumns =
  "id,title,content,show,sort,revision,img_url,tags,popup,created_at,updated_at";
export interface NoticeRow {
  id: number;
  title: string;
  content: string;
  show: number;
  sort: number;
  revision: number;
  img_url: string;
  tags: string;
  popup: number;
  created_at: number;
  updated_at: number;
}
export function noticeView(row: NoticeRow) {
  return {
    ...row,
    tags: noticeTags.parse(JSON.parse(row.tags)),
    popup: !!row.popup,
  };
}
