import { fireEvent, render, screen } from '@testing-library/react';
import { MantineProvider } from '@mantine/core';
import { beforeEach, describe, expect, it } from 'vitest';
import { theme } from '../theme';
import { SplitColumn, Splitter, useStoredSize } from './Splitter';

function Pane() {
  const [width, resize, reset] = useStoredSize('test.width', 300, 100, 500);
  return (
    <MantineProvider theme={theme}>
      <div data-testid="pane" style={{ width }} />
      <Splitter direction="vertical" label="Ширина списка" value={width} onResize={resize} onReset={reset} />
    </MantineProvider>
  );
}

const width = () => screen.getByTestId('pane').style.width;
const handle = () => screen.getByRole('separator', { name: 'Ширина списка' });

describe('Splitter', () => {
  beforeEach(() => localStorage.clear());

  it('Splitter_Drag_ChangesAndRemembers', () => {
    const { unmount } = render(<Pane />);
    fireEvent.pointerDown(handle(), { clientX: 300, pointerId: 1 });
    fireEvent.pointerMove(handle(), { clientX: 380, pointerId: 1 });
    fireEvent.pointerUp(handle(), { clientX: 380, pointerId: 1 });
    expect(width()).toBe('380px');
    unmount();

    render(<Pane />);
    expect(width()).toBe('380px');
  });

  it('Splitter_Drag_KeepsLimits', () => {
    render(<Pane />);
    fireEvent.pointerDown(handle(), { clientX: 300, pointerId: 1 });
    fireEvent.pointerMove(handle(), { clientX: 2000, pointerId: 1 });
    expect(width()).toBe('500px');
    fireEvent.pointerMove(handle(), { clientX: -2000, pointerId: 1 });
    expect(width()).toBe('100px');
  });

  it('Splitter_DoubleClick_Resets', () => {
    localStorage.setItem('test.width', '450');
    render(<Pane />);
    expect(width()).toBe('450px');
    fireEvent.doubleClick(handle());
    expect(width()).toBe('300px');
    expect(localStorage.getItem('test.width')).toBeNull();
  });

  it('Splitter_Arrows_Step', () => {
    render(<Pane />);
    fireEvent.keyDown(handle(), { key: 'ArrowRight' });
    expect(width()).toBe('316px');
    fireEvent.keyDown(handle(), { key: 'ArrowLeft' });
    fireEvent.keyDown(handle(), { key: 'ArrowLeft' });
    expect(width()).toBe('284px');
    expect(handle().getAttribute('aria-valuenow')).toBe('284');
  });
});

describe('SplitColumn', () => {
  beforeEach(() => localStorage.clear());

  it('SplitColumn_RemembersShare_DoubleClickResets', () => {
    localStorage.setItem('test.share', '0.3');
    render(<MantineProvider theme={theme}><SplitColumn storageKey="test.share" label="Высота 3D-вида" top={<span>3D</span>} bottom={<span>Карточка</span>} /></MantineProvider>);
    const top = screen.getByText('3D').parentElement!;
    expect(top.style.flex).toContain('30%');
    fireEvent.doubleClick(screen.getByRole('separator', { name: 'Высота 3D-вида' }));
    expect(top.style.flex).toContain('60%');
  });
});
