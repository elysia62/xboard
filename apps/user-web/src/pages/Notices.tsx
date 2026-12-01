import { useState } from "react";
import { USER, type Notice } from "@xboard/api-client";
import {
  Button,
  Empty,
  Modal,
  PageHeader,
  Pager,
  Panel,
  QueryState,
  date,
  useQuery,
  NoticeContent,
} from "@xboard/ui";

export function Notices() {
  const [page, setPage] = useState(1);
  const query = useQuery<Notice[]>(`${USER}/notice/fetch?page=${page}`);
  const [selected, setSelected] = useState<Notice | null>(null);
  return (
    <>
      <PageHeader
        eyebrow="STAY UP TO DATE"
        title="站点公告"
        description="服务维护、线路调整与站点消息。"
        action={
          <Button variant="secondary" onClick={query.reload}>
            刷新公告
          </Button>
        }
      />
      <Panel>
        <QueryState
          loading={query.loading}
          error={query.error}
          retry={query.reload}
        >
          {query.data?.length ? (
            query.data.map((notice) => (
              <article className="notice-item" key={notice.id}>
                <div className="row-between">
                  <h3>{notice.title}</h3>
                  <time>{date(notice.created_at)}</time>
                </div>
                <NoticeContent notice={notice} compact />
                <Button variant="ghost" onClick={() => setSelected(notice)}>
                  阅读全文
                </Button>
              </article>
            ))
          ) : (
            <Empty
              title="暂时没有公告"
              description="站点发布服务消息后会显示在这里。"
            />
          )}
          <Pager
            page={page}
            count={query.data?.length ?? 0}
            onChange={setPage}
          />
        </QueryState>
      </Panel>
      {selected && (
        <Modal title={selected.title} wide onClose={() => setSelected(null)}>
          <p className="tiny muted">{date(selected.created_at, true)}</p>
          <NoticeContent notice={selected} />
        </Modal>
      )}
    </>
  );
}
