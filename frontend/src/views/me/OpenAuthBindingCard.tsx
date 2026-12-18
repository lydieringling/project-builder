import * as React from 'react';
import OpenAuthIdentityLabel from '@/components/common/OpenAuthIdentityLabel';
import Alert from '@mui/material/Alert';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import CardContent from '@mui/material/CardContent';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import Stack from '@mui/material/Stack';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import { toApiError } from '@/api/client';
import { getBindingStatus, startBinding, unlinkOpenAuth, type BindingStatus } from '@/api/openAuth';

export default function OpenAuthBindingCard() {
  const [status, setStatus] = React.useState<BindingStatus>();
  const [open, setOpen] = React.useState(false);
  const [password, setPassword] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string>();

  React.useEffect(() => {
    const controller = new AbortController();
    void getBindingStatus(controller.signal).then((binding) => {
      if (!controller.signal.aborted) setStatus(binding);
    }).catch(() => {});
    return () => controller.abort();
  }, []);

  if (!status || (!status.enabled && !status.bound)) return null;
  const { bound } = status;

  function close() {
    setOpen(false);
    setPassword('');
    setError(undefined);
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!password || busy) return;
    setBusy(true);
    setError(undefined);
    try {
      if (bound) {
        const response = await unlinkOpenAuth(password);
        if (response.session_ended) {
          window.location.replace('/login');
          return;
        }
        setStatus((current) => current && { enabled: current.enabled, bound: false });
        close();
      } else {
        const response = await startBinding(password);
        window.location.assign(response.authorization_url);
      }
    } catch (reason) {
      setError(toApiError(reason).message);
    } finally {
      setPassword('');
      setBusy(false);
    }
  }

  return (
    <>
      <Card variant="outlined" sx={{ mt: 3 }}>
        <CardContent>
          <Stack spacing={1.5} sx={{ alignItems: 'flex-start' }}>
            <Typography component="h2" variant="h6">OpenAuth 绑定</Typography>
            {status.bound ? <OpenAuthIdentityLabel identity={status} /> : (
              <Typography color="text.secondary" variant="body2">绑定后可用 OpenAuth 登录当前 Worklane 账号。</Typography>
            )}
            <Button variant="outlined" onClick={() => setOpen(true)}>{bound ? '解除绑定' : '绑定 OpenAuth'}</Button>
          </Stack>
        </CardContent>
      </Card>
      <Dialog open={open} onClose={busy ? undefined : close} maxWidth="xs" fullWidth>
        <form onSubmit={(event) => void submit(event)}>
          <DialogTitle>{bound ? '解除 OpenAuth 绑定' : '绑定 OpenAuth'}</DialogTitle>
          <DialogContent>
            <Stack spacing={2} sx={{ pt: 1 }}>
              {status.bound && <OpenAuthIdentityLabel identity={status} />}
              <Typography variant="body2">
                {bound ? '输入当前 Worklane 密码确认解绑。通过此绑定登录的 Worklane 会话将失效。' : '输入当前 Worklane 密码验证本人身份，然后前往 OpenAuth。'}
              </Typography>
              {error && <Alert severity="error">{error}</Alert>}
              <TextField label="当前 Worklane 密码" type="password" autoComplete="current-password" autoFocus required
                disabled={busy} value={password} onChange={(event) => setPassword(event.target.value)} />
            </Stack>
          </DialogContent>
          <DialogActions>
            <Button disabled={busy} onClick={close}>取消</Button>
            <Button type="submit" variant="contained" loading={busy} disabled={!password}>{bound ? '确认解绑' : '继续'}</Button>
          </DialogActions>
        </form>
      </Dialog>
    </>
  );
}
