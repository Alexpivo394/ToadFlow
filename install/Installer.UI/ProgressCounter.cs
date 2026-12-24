using System;

namespace Installer.UI;

/// <summary>
///     Общий ход из сообщений MSI (INSTALLMESSAGE_PROGRESS): составление сценария — первая десятая, выполнение — почти всё остальное.
///     У обновления выполнений несколько (новая версия, потом удаление прежней): каждое следующее занимает остаток полосы.
/// </summary>
public sealed class ProgressCounter
{
    private const double ScriptShare = 0.1;
    private const double ExecutionShare = 0.9;

    private long _total;
    private long _done;
    private long _step;
    private double _from;
    private double _to;
    private bool _stepOnActionData;

    /// <summary>От 0 до 1; единицу ставит конец установки.</summary>
    public double Progress { get; private set; }

    /// <summary>Идёт выполнение, а не составление сценария: действия с одинаковыми именами бывают в обеих частях.</summary>
    public bool Executing { get; private set; }

    /// <param name="fields">Поля 1–4 записи: вид, число шагов, направление или «двигать по ActionData», часть (0 — выполнение).</param>
    public void OnProgress(int[] fields)
    {
        switch (fields[0])
        {
            // Пустые части Windows шлёт до начала работы и пока ждёт службу: они ничего не начинают.
            case 0 when fields[1] <= 0:
                return;
            case 0:
                Executing = fields[3] == 0;
                // Обратный ход — откат: полоса стоит, об откате скажет страница ошибки.
                _total = fields[2] == 0 ? fields[1] : 0;
                _done = 0;
                _stepOnActionData = false;
                _from = Progress;
                _to = Executing ? Progress + (1 - Progress) * ExecutionShare : Math.Max(Progress, ScriptShare);
                break;
            case 1: // сколько шагов даёт каждая ActionData действия
                _step = fields[1];
                _stepOnActionData = fields[2] != 0;
                break;
            case 2:
                Move(fields[1]);
                break;
            case 3 when _total > 0: // работы больше, чем объявлено
                _total += fields[1];
                break;
        }
    }

    public void OnActionData()
    {
        if (_stepOnActionData) Move(_step);
    }

    private void Move(long ticks)
    {
        if (_total <= 0) return;
        _done = Math.Max(0, Math.Min(_total, _done + ticks));
        // Назад полоса не идёт, даже если объём работ вырос.
        Progress = Math.Max(Progress, _from + (_to - _from) * _done / _total);
    }
}
