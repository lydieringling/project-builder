import * as React from 'react';
import OpenAuthIdentityLabel from '@/components/common/OpenAuthIdentityLabel';
import Alert from '@mui/material/Alert';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import CardContent from '@mui/material/CardContent';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import { useSearchParams } from 'react-router';
import { toApiError } from '@/api/client';
import { confirmOpenAuth, getConfirmation, type OpenAuthConfirmation } from '@/api/openAuth';

const resultMessages: Record<string, string> = {
  cancelled: 'OpenAuth 操作已取消。',
  unavailable: 'OpenAuth 入口暂不可用。你仍可使用 Worklane 的用户名或邮箱和密码登录。',
  failed: '无法使用此 OpenAuth 身份完成操作。请确认平台授权和 Worklane 的账号状态后重试。',
};

export default function OpenAuthResultView() {
  const [params] = useSearchParams();
  const transaction = params.get('transaction');
  const result = params.get('result');
  const [pending, setPending] = React.useState<OpenAuthConfirmation>();
  const [error, setError] = React.useState<string>();
  const [busy, setBusy] = React.useState(false);

  React.useEffect(() => {
    setPending(undefined);
    setError(undefined);
    if (!transaction) return;
    const controller = new AbortController();
    void getConfirmation(transaction, controller.signal).then((confirmation) => {
      if (!controller.signal.aborted) setPending(confirmation);
    }).catch((reason) => {
      if (!controller.signal.aborted) setError(toApiError(reason).message);
    });
    return () => controller.abort();
  }, [transaction]);

  async function submit(confirm: boolean) {
    if (!transaction) return;
    setBusy(true);
    try {
      const response = await confirmOpenAuth(transaction, confirm);
      window.location.replace(response.return_to);
    } catch (reason) {
      setPending(undefined);
      setError(toApiError(reason).message);
      setBusy(false);
    }
  }

  return (
    <Card sx={{ width: '100%', maxWidth: 560, mx: 'auto', my: 'auto' }}>
      <CardContent>
        <Stack spacing={2}>
          <Typography variant="h5" component="h1">
            {pending?.kind === 'switch' ? '切换 Worklane 账号' : pending?.kind === 'bind' ? '确认 OpenAuth 绑定' : pending ? '确认登录 Worklane' : 'OpenAuth'}
          </Typography>
          {pending && (
            <>
              <Stack spacing={1.5} sx={{ p: 2, bgcolor: 'action.hover', borderRadius: 1, overflowWrap: 'anywhere' }}>
                <OpenAuthIdentityLabel identity={pending} />
                <Stack spacing={0.5} sx={{ borderTop: 1, borderColor: 'divider', pt: 1.5 }}>
                  <Typography variant="body2" color="text.secondary">
                    {pending.kind === 'bind' ? '当前 Worklane 账号' : '将登录的 Worklane 账号'}
                  </Typography>
                  <Typography sx={{ fontWeight: 600 }}><bdi>{pending.kind === 'bind' ? pending.current_account : pending.target_account}</bdi></Typography>
                </Stack>
              </Stack>
              {pending.kind === 'switch' && <Alert severity="info">当前登录的是「{pending.current_account}」。取消将保留当前账号。</Alert>}
              {pending.kind === 'bind' && <Typography variant="body2">请核对两个账号。绑定后仍可使用原密码登录。</Typography>}
            </>
          )}
          {pending && (
            <Stack direction="row" spacing={1} sx={{ justifyContent: 'flex-end' }}>
              <Button disabled={busy} onClick={() => void submit(false)}>取消</Button>
              <Button loading={busy} variant="contained" onClick={() => void submit(true)}>
                {pending.kind === 'switch' ? '确认切换' : pending.kind === 'bind' ? '确认绑定' : '确认登录'}
              </Button>
            </Stack>
          )}
          {!pending && !error && transaction && <Typography role="status">正在检查操作状态…</Typography>}
          {(error || !transaction) && (
            <>
              <Alert severity={result === 'cancelled' ? 'info' : 'warning'}>{error ?? resultMessages[result ?? 'failed'] ?? resultMessages.failed}</Alert>
              <Stack direction="row" spacing={1} sx={{ flexWrap: 'wrap' }}>
                <Button href="/login">返回登录页</Button>
                <Button href="/me">前往个人信息</Button>
              </Stack>
            </>
          )}
        </Stack>
      </CardContent>
    </Card>
  );
}
