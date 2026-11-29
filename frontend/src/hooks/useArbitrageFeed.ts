import { useEffect, useReducer, useRef } from 'react';
import { log } from '../log';
import { parseServerMessage } from '../protocol/parse';
import type { ServerMessage } from '../protocol/types';
import { type FeedState, initialState, reducer } from '../state/reducer';
import { createWsClient } from '../ws/client';

export interface FeedOptions {
  /** テストで差し替えるための WebSocket 実装 */
  WebSocketImpl?: typeof WebSocket;
}

/**
 * バックエンドに接続し、受信したメッセージを画面用の状態に反映する。
 * 板の更新は秒間数十件届くため、1フレーム分をまとめて1回の再描画にする。
 */
export function useArbitrageFeed(url: string, options: FeedOptions = {}): FeedState {
  const [state, dispatch] = useReducer(reducer, initialState);
  const pending = useRef<ServerMessage[]>([]);
  const flushScheduled = useRef(false);

  useEffect(() => {
    let active = true;
    // 描画のタイミングで反映する予約。タイマーで予約したときと、予約が無いときは null
    let frame: number | null = null;

    function flush(): void {
      flushScheduled.current = false;
      frame = null;
      if (!active || pending.current.length === 0) {
        return;
      }
      const messages = pending.current;
      pending.current = [];
      dispatch({ type: 'messages', messages });
    }

    function scheduleFlush(): void {
      if (flushScheduled.current) {
        return;
      }
      flushScheduled.current = true;
      // 画面の描画タイミングに合わせてまとめる。バックグラウンドタブでは rAF が止まるので setTimeout で補う
      if (typeof requestAnimationFrame === 'function' && document.visibilityState === 'visible') {
        frame = requestAnimationFrame(flush);
      } else {
        setTimeout(flush, 100);
      }
    }

    // 予約した rAF は、呼ばれる前にタブが非表示になると表示に戻るまで呼ばれず、その間の受信分が反映されない。
    // 非表示になった時点で予約をタイマーへ移す
    function onVisibilityChange(): void {
      if (document.visibilityState !== 'visible' && frame !== null) {
        cancelAnimationFrame(frame);
        frame = null;
        setTimeout(flush, 100);
      }
    }
    document.addEventListener('visibilitychange', onVisibilityChange);

    const client = createWsClient({
      url,
      ...(options.WebSocketImpl ? { WebSocketImpl: options.WebSocketImpl } : {}),
      onStatus: (status) => {
        if (active) {
          dispatch({ type: 'connection', status });
        }
      },
      onMessage: (raw) => {
        try {
          pending.current.push(parseServerMessage(raw));
        } catch (err) {
          log.warn('サーバーからのメッセージを解釈できません', err);
          return;
        }
        scheduleFlush();
      },
    });

    return () => {
      active = false;
      pending.current = [];
      document.removeEventListener('visibilitychange', onVisibilityChange);
      client.close();
    };
  }, [url, options.WebSocketImpl]);

  return state;
}
