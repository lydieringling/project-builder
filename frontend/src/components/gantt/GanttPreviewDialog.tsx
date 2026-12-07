import * as React from 'react';
import CloseIcon from '@mui/icons-material/Close';
import FullscreenIcon from '@mui/icons-material/Fullscreen';
import FullscreenExitIcon from '@mui/icons-material/FullscreenExit';
import Box from '@mui/material/Box';
import Dialog from '@mui/material/Dialog';
import IconButton from '@mui/material/IconButton';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';

interface GanttPreviewDialogProps {
  title: string;
  busy: boolean;
  controls: React.ReactNode;
  children: React.ReactNode;
  onClose: () => void;
}

function exitFullscreen() {
  if (document.fullscreenElement === document.documentElement) {
    void document.exitFullscreen().catch(() => {});
  }
}

export default function GanttPreviewDialog({ title, busy, controls, children, onClose }: GanttPreviewDialogProps) {
  const titleId = React.useId();
  const [expanded, setExpanded] = React.useState(false);
  const [pending, setPending] = React.useState(false);
  // Target the document so MUI overlays portalled to body remain visible.
  const request = React.useRef<object | null>(null);

  React.useEffect(() => {
    function syncFullscreen() {
      if (request.current && document.fullscreenElement === null) {
        request.current = null;
        setExpanded(false);
      }
    }
    document.addEventListener('fullscreenchange', syncFullscreen);
    return () => {
      document.removeEventListener('fullscreenchange', syncFullscreen);
      if (request.current) {
        request.current = null;
        exitFullscreen();
      }
    };
  }, []);

  function leaveFullscreen() {
    if (request.current) {
      request.current = null;
      exitFullscreen();
    }
    setExpanded(false);
  }

  async function enterFullscreen() {
    setExpanded(true);
    if (!document.fullscreenEnabled || document.fullscreenElement || !document.documentElement.requestFullscreen) return;

    const token = {};
    request.current = token;
    setPending(true);
    try {
      await document.documentElement.requestFullscreen();
      if (request.current !== token) exitFullscreen();
    } catch {
      if (request.current === token) request.current = null;
    } finally {
      setPending(false);
    }
  }

  const fullscreenLabel = expanded ? '退出全屏' : '全屏';
  return (
    <Dialog
      open
      maxWidth={false}
      fullScreen={expanded}
      aria-labelledby={titleId}
      onClose={(_, reason) => {
        if (reason !== 'escapeKeyDown' || busy || pending) return;
        if (expanded) leaveFullscreen();
        else onClose();
      }}
      slotProps={{
        paper: {
          sx: {
            width: expanded ? '100%' : { xs: 'calc(100vw - 16px)', sm: 'min(1440px, calc(100vw - 48px))' },
            height: expanded ? '100dvh' : { xs: 'calc(100dvh - 24px)', sm: 'calc(100dvh - 64px)' },
            maxHeight: 'none',
            m: expanded ? 0 : { xs: 1, sm: 3 },
            overflow: 'hidden',
          },
        },
      }}
    >
      <Stack direction="row" sx={{ alignItems: 'center', gap: 0.5, px: { xs: 1.5, sm: 2.5 }, py: 1,
        borderBottom: 1, borderColor: 'divider', flexShrink: 0 }}>
        <Typography id={titleId} component="h2" variant="h6" noWrap title={title} sx={{ flex: 1, minWidth: 0 }}>
          {title}
        </Typography>
        <IconButton
          aria-label={fullscreenLabel}
          title={fullscreenLabel}
          disabled={busy || pending}
          onClick={() => expanded ? leaveFullscreen() : void enterFullscreen()}
        >
          {expanded ? <FullscreenExitIcon /> : <FullscreenIcon />}
        </IconButton>
        <IconButton aria-label="关闭进度预览" title="关闭进度预览" onClick={onClose} disabled={busy || pending}>
          <CloseIcon />
        </IconButton>
      </Stack>
      <Stack direction="row" sx={{ justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 1,
        px: { xs: 1.5, sm: 2.5 }, py: 1, flexShrink: 0 }}>
        {controls}
      </Stack>
      <Box sx={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
        {children}
      </Box>
    </Dialog>
  );
}
