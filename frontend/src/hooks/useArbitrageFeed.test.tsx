import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeWebSocket, FakeWebSocketImpl } from '../test/fakeWebSocket';
import { initFixture, pairFixture } from '../test/fixtures';
import { useArbitrageFeed } from './useArbitrageFeed';

describe('useArbitrageFeed', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    FakeWebSocket.reset();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  function render() {
    return renderHook(() => useArbitrageFeed('ws://test/ws', { WebSocketImpl: FakeWebSocketImpl }));
  }

  function flushFrame() {
    act(() => {
      vi.advanceTimersByTime(100);
    });
  }

  it('init を受信すると状態が初期化される', () => {
    const { result } = render();
    expect(result.current.connection).toBe('connecting');
    expect(result.current.initialized).toBe(false);

    act(() => FakeWebSocket.latest().simulateOpen());
    expect(result.current.connection).toBe('connected');

    act(() => FakeWebSocket.latest().simulateMessage(JSON.stringify(initFixture())));
    flushFrame();
    expect(result.current.initialized).toBe(true);
    expect(result.current.pairs).toHaveLength(2);
  });

  it('同じフレームに届いた複数の更新をまとめて反映する', () => {
    const { result } = render();
    const init = initFixture();
    act(() => {
      const ws = FakeWebSocket.latest();
      ws.simulateOpen();
      ws.simulateMessage(JSON.stringify(init));
      ws.simulateMessage(
        JSON.stringify({
          type: 'pair',
          seq: init.seq + 1,
          pair: pairFixture({ pair: 'BTC/USDT', updatedAt: '2026-09-02T12:00:01.000Z' }),
        }),
      );
      ws.simulateMessage(
        JSON.stringify({
          type: 'pair',
          seq: init.seq + 2,
          pair: pairFixture({ pair: 'BTC/USDT', updatedAt: '2026-09-02T12:00:02.000Z' }),
        }),
      );
    });
    expect(result.current.initialized).toBe(false); // まだフレームが来ていない
    flushFrame();
    expect(result.current.seq).toBe(init.seq + 2);
    expect(result.current.pairs[0]?.updatedAt).toBe('2026-09-02T12:00:02.000Z');
  });

  it('壊れたメッセージは無視して続行する', () => {
    const { result } = render();
    act(() => {
      const ws = FakeWebSocket.latest();
      ws.simulateOpen();
      ws.simulateMessage('not json');
      ws.simulateMessage(JSON.stringify(initFixture()));
    });
    flushFrame();
    expect(result.current.initialized).toBe(true);
  });

  it('切断されると接続状態が変わり、データは保持される', () => {
    const { result } = render();
    act(() => {
      FakeWebSocket.latest().simulateOpen();
      FakeWebSocket.latest().simulateMessage(JSON.stringify(initFixture()));
    });
    flushFrame();
    act(() => FakeWebSocket.latest().simulateClose());
    expect(result.current.connection).toBe('disconnected');
    expect(result.current.pairs).toHaveLength(2);
  });

  describe('タブの表示・非表示', () => {
    /** ブラウザと同じく、タブが非表示の間は requestAnimationFrame に渡した処理を呼ばない */
    function stubAnimationFrames() {
      const callbacks = new Map<number, FrameRequestCallback>();
      let nextId = 1;
      vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
        callbacks.set(nextId, callback);
        return nextId++;
      });
      vi.stubGlobal('cancelAnimationFrame', (id: number) => {
        callbacks.delete(id);
      });
      return {
        /** 表示中のタブに次の描画のタイミングが来た */
        runFrame() {
          const due = [...callbacks.values()];
          callbacks.clear();
          act(() => {
            for (const callback of due) {
              callback(performance.now());
            }
          });
        },
      };
    }

    function setVisibility(state: DocumentVisibilityState) {
      vi.spyOn(document, 'visibilityState', 'get').mockReturnValue(state);
      act(() => {
        document.dispatchEvent(new Event('visibilitychange'));
      });
    }

    function pairMessage(seq: number, updatedAt: string) {
      return JSON.stringify({
        type: 'pair',
        seq,
        pair: pairFixture({ pair: 'BTC/USDT', updatedAt }),
      });
    }

    it('表示中に受信したメッセージは、次の描画のタイミングで反映する', () => {
      const frames = stubAnimationFrames();
      const { result } = render();
      act(() => {
        FakeWebSocket.latest().simulateOpen();
        FakeWebSocket.latest().simulateMessage(JSON.stringify(initFixture()));
      });
      expect(result.current.initialized).toBe(false);
      frames.runFrame();
      expect(result.current.initialized).toBe(true);
    });

    it('反映を待っている間にタブが非表示になっても、その分とその後に受信した分を反映する', () => {
      stubAnimationFrames();
      const { result } = render();
      const init = initFixture();
      act(() => {
        FakeWebSocket.latest().simulateOpen();
        FakeWebSocket.latest().simulateMessage(JSON.stringify(init));
      });
      setVisibility('hidden');
      flushFrame();
      expect(result.current.initialized).toBe(true);

      act(() =>
        FakeWebSocket.latest().simulateMessage(
          pairMessage(init.seq + 1, '2026-09-02T12:00:01.000Z'),
        ),
      );
      flushFrame();
      expect(result.current.seq).toBe(init.seq + 1);
      expect(result.current.pairs[0]?.updatedAt).toBe('2026-09-02T12:00:01.000Z');
    });

    it('非表示から表示に戻った後も、受信したメッセージを反映する', () => {
      const frames = stubAnimationFrames();
      const { result } = render();
      const init = initFixture();
      act(() => {
        FakeWebSocket.latest().simulateOpen();
        FakeWebSocket.latest().simulateMessage(JSON.stringify(init));
      });
      setVisibility('hidden');
      flushFrame();
      setVisibility('visible');
      frames.runFrame();
      expect(result.current.seq).toBe(init.seq);

      act(() =>
        FakeWebSocket.latest().simulateMessage(
          pairMessage(init.seq + 1, '2026-09-02T12:00:01.000Z'),
        ),
      );
      frames.runFrame();
      expect(result.current.seq).toBe(init.seq + 1);
    });
  });

  it('アンマウントで接続を閉じる', () => {
    const { unmount } = render();
    const ws = FakeWebSocket.latest();
    unmount();
    // 確立前に閉じるとブラウザが警告を出すので、確立を待ってから閉じる
    expect(ws.closeCalled).toBe(false);
    ws.simulateOpen();
    expect(ws.closeCalled).toBe(true);
  });
});
