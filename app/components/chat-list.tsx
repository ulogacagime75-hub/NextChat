import DeleteIcon from "../icons/delete.svg";
import DragIcon from "../icons/drag.svg";

import styles from "./home.module.scss";
import {
  DragDropContext,
  Droppable,
  Draggable,
  OnDragEndResponder,
} from "@hello-pangea/dnd";

import { useChatStore } from "../store";
import { traceUI } from "../account/ui-trace";

import Locale from "../locales";
import { useLocation, useNavigate } from "react-router-dom";
import { Path } from "../constant";
import { MaskAvatar } from "./mask";
import { Mask } from "../store/mask";
import { useRef, useEffect, useMemo, type MouseEventHandler } from "react";
import { showConfirm } from "./ui-lib";
import { useMobileScreen } from "../utils";
import clsx from "clsx";

export function ChatItem(props: {
  onClick?: () => void;
  onDelete?: MouseEventHandler<HTMLButtonElement>;
  title: string;
  count: number;
  time: number;
  selected: boolean;
  id: string;
  index: number;
  narrow?: boolean;
  mask: Mask;
}) {
  const draggableRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (props.selected && draggableRef.current) {
      draggableRef.current?.scrollIntoView({
        block: "center",
      });
    }
  }, [props.selected]);

  const { pathname: currentPath } = useLocation();
  const formattedTime = useMemo(
    () => (props.narrow ? "" : new Date(props.time).toLocaleString()),
    [props.time, props.narrow],
  );
  return (
    <Draggable draggableId={`${props.id}`} index={props.index}>
      {(provided) => (
        <div
          className={clsx(styles["chat-item"], {
            [styles["chat-item-selected"]]:
              props.selected &&
              (currentPath === Path.Chat || currentPath === Path.Home),
          })}
          ref={(ele) => {
            draggableRef.current = ele;
            provided.innerRef(ele);
          }}
          {...provided.draggableProps}
          title={`${props.title}\n${Locale.ChatItem.ChatItemCount(
            props.count,
          )}`}
        >
          {/* A long press starts a drag even on wide touch screens. Only the
              dedicated grip may claim it, including in the collapsed sidebar. */}
          <span
            className={styles["chat-grip"]}
            {...provided.dragHandleProps}
            aria-label="拖动调整会话顺序"
          >
            <DragIcon />
          </span>
          <button
            type="button"
            className={styles["chat-open"]}
            onClick={props.onClick}
            aria-current={props.selected ? "true" : undefined}
            aria-label={props.narrow ? props.title : undefined}
          >
            {props.narrow ? (
              <span className={styles["chat-item-narrow"]}>
                <span className={clsx(styles["chat-item-avatar"], "no-dark")}>
                  <MaskAvatar
                    avatar={props.mask.avatar}
                    model={props.mask.modelConfig.model}
                  />
                </span>
                <span className={styles["chat-item-narrow-count"]}>
                  {props.count}
                </span>
              </span>
            ) : (
              <>
                <span className={styles["chat-item-title"]}>{props.title}</span>
                <span className={styles["chat-item-info"]}>
                  <span className={styles["chat-item-count"]}>
                    {Locale.ChatItem.ChatItemCount(props.count)}
                  </span>
                  <span className={styles["chat-item-date"]}>
                    {formattedTime}
                  </span>
                </span>
              </>
            )}
          </button>
          <button
            type="button"
            aria-label={`${Locale.Chat.Actions.Delete} ${props.title}`}
            className={styles["chat-item-delete"]}
            onClick={props.onDelete}
          >
            <DeleteIcon />
          </button>
        </div>
      )}
    </Draggable>
  );
}

export function ChatList(props: { narrow?: boolean }) {
  const [sessions, selectedIndex, selectSession, moveSession] = useChatStore(
    (state) => [
      state.sessions,
      state.currentSessionIndex,
      state.selectSession,
      state.moveSession,
    ],
  );
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const opening = useRef(false);
  const isMobileScreen = useMobileScreen();

  const onDragEnd: OnDragEndResponder = (result) => {
    const { destination, source } = result;
    if (!destination || document.hidden || document.body.inert) return;
    const current = useChatStore.getState().sessions;
    if (
      current[source.index]?.id !== result.draggableId ||
      destination.index >= current.length
    )
      return;

    if (
      destination.droppableId === source.droppableId &&
      destination.index === source.index
    ) {
      return;
    }

    moveSession(source.index, destination.index);
  };

  return (
    <DragDropContext onDragEnd={onDragEnd}>
      <Droppable droppableId="chat-list">
        {(provided) => (
          <div
            className={styles["chat-list"]}
            ref={provided.innerRef}
            {...provided.droppableProps}
          >
            {sessions.map((item, i) => (
              <ChatItem
                title={item.topic}
                time={item.lastUpdate}
                count={item.messages.length}
                key={item.id}
                id={item.id}
                index={i}
                selected={i === selectedIndex}
                onClick={() => {
                  if (document.hidden || document.body.inert) return;
                  const current = useChatStore.getState();
                  if (current.sessions[i]?.id !== item.id) return;
                  // HashRouter pushes synchronously but the new screen can
                  // commit later. Allow another selection, never push the
                  // identical route twice or debounce a return to the list.
                  const inChat =
                    pathname === Path.Chat ||
                    window.location.hash === "#" + Path.Chat ||
                    opening.current;
                  if (inChat && current.currentSessionIndex === i) return;
                  traceUI("select");
                  selectSession(i);
                  if (document.hidden || document.body.inert) return;
                  if (!inChat) {
                    opening.current = true;
                    queueMicrotask(() => {
                      opening.current = false;
                    });
                    navigate(Path.Chat);
                  }
                  traceUI("navigated");
                }}
                onDelete={async (event) => {
                  if (document.hidden || document.body.inert) return;
                  const button = event.currentTarget;
                  const confirm =
                    props.narrow ||
                    isMobileScreen ||
                    navigator.maxTouchPoints > 0;
                  if (confirm && !(await showConfirm(Locale.Home.DeleteChat)))
                    return;
                  if (
                    !button.isConnected ||
                    document.hidden ||
                    document.body.inert
                  )
                    return;
                  // Sync can change the row order while the dialog is open.
                  const current = useChatStore.getState();
                  const index = current.sessions.findIndex(
                    (s) => s.id === item.id,
                  );
                  if (index >= 0) current.deleteSession(index);
                }}
                narrow={props.narrow}
                mask={item.mask}
              />
            ))}
            {provided.placeholder}
          </div>
        )}
      </Droppable>
    </DragDropContext>
  );
}
