import * as React from 'react';
import CloseIcon from '@mui/icons-material/Close';
import FilterListIcon from '@mui/icons-material/FilterList';
import RestartAltIcon from '@mui/icons-material/RestartAlt';
import Button from '@mui/material/Button';
import Drawer from '@mui/material/Drawer';
import IconButton from '@mui/material/IconButton';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';

interface FilterDrawerProps {
  activeCount: number;
  context?: string;
  onReset: () => void;
  onResetMouseDown?: React.MouseEventHandler<HTMLButtonElement>;
  children: React.ReactNode;
}

export default function FilterDrawer({ activeCount, context, onReset, onResetMouseDown, children }: FilterDrawerProps) {
  const [open, setOpen] = React.useState(false);
  const titleId = React.useId();
  const drawerId = React.useId();
  const close = () => setOpen(false);

  return (
    <>
      <Stack direction="row" sx={{ alignItems: 'center', gap: 1.5 }}>
        <Button
          variant="outlined"
          startIcon={<FilterListIcon />}
          onClick={() => setOpen(true)}
          aria-haspopup="dialog"
          aria-expanded={open}
          aria-controls={drawerId}
          sx={{ flexShrink: 0 }}
        >
          {activeCount ? `筛选（${activeCount} 项）` : '筛选'}
        </Button>
        {context ? <Typography variant="body2" color="text.secondary" noWrap title={context}>{context}</Typography> : null}
      </Stack>
      <Drawer
        anchor="right"
        open={open}
        onClose={close}
        ModalProps={{ keepMounted: true }}
        slotProps={{
          paper: {
            id: drawerId,
            'aria-labelledby': titleId,
            sx: {
              width: { xs: '100%', sm: 460 },
              top: { xs: 56, sm: 64 },
              height: { xs: 'calc(100% - 56px)', sm: 'calc(100% - 64px)' },
              overflow: 'hidden',
            },
          },
        }}
      >
        <Stack direction="row" sx={{ alignItems: 'center', justifyContent: 'space-between', px: 2.5, py: 1 }}>
          <Typography id={titleId} component="h2" variant="h6">筛选条件</Typography>
          <IconButton onClick={close} aria-label="关闭筛选"><CloseIcon /></IconButton>
        </Stack>
        <Stack spacing={2.5} sx={{ flex: 1, minHeight: 0, overflowY: 'auto', px: 2.5, py: 2 }}>
          {children}
        </Stack>
        <Stack direction="row" sx={{ justifyContent: 'space-between', borderTop: 1, borderColor: 'divider', p: 2 }}>
          <Button
            variant="outlined"
            startIcon={<RestartAltIcon />}
            onMouseDown={onResetMouseDown}
            onClick={onReset}
          >
            重置
          </Button>
          <Button variant="contained" onClick={close}>完成</Button>
        </Stack>
      </Drawer>
    </>
  );
}
