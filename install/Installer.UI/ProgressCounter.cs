using System;

namespace Installer.UI;

/// <summary>Общий ход из сообщений MSI (INSTALLMESSAGE_PROGRESS): составление сценария — первая десятая, выполнение — остальное.</summary>
public sealed class ProgressCounter
{
    private const double ScriptShare = 0.1;

    private long _total;
    private long _done;
    private long _step;
    private bool _forward = true;
    private bool _stepOnActionData;

    /// <summary>От 0 до 1.</summary>
    public double Progress { get; private set; }

    /// <summary>Идёт выполнение, а не составление сценария: действия с одинаковыми именами бывают в обеих частях.</summary>
    public bool Executing { get; private set; }

    /// <param name="fields">Поля 1–4 записи: вид, число шагов, направление или «двигать по ActionData», часть (0 — выполнение).</param>
    public void OnProgress(int[] fields)
    {
        switch (fields[0])
        {
            case 0: // начало части
                _total = Math.Max(1, fields[1]);
                _forward = fields[2] == 0;
                Executing = fields[3] == 0;
                _done = _forward ? 0 : _total;
                _stepOnActionData = false;
                break;
            case 1: // сколько шагов даёт каждая ActionData действия
                _step = fields[1];
                _stepOnActionData = fields[2] != 0;
                break;
            case 2:
                Move(fields[1]);
                break;
            case 3: // работы больше, чем объявлено
                _total += fields[1];
                break;
        }

        Update();
    }

    public void OnActionData()
    {
        if (!_stepOnActionData) return;
        Move(_step);
        Update();
    }

    private void Move(long ticks) => _done = Math.Max(0, Math.Min(_total, _done + (_forward ? ticks : -ticks)));

    private void Update()
    {
        var fraction = _total <= 0 ? 0 : (double)_done / _total;
        var value = Executing ? ScriptShare + (1 - ScriptShare) * fraction : ScriptShare * fraction;
        // Назад полоса не идёт: об откате скажет страница ошибки.
        if (value > Progress) Progress = Math.Min(1, value);
    }
}
