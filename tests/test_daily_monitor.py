"""Offline regression tests for AP-X daily health (JST)."""
import os
import io
import json
from urllib.error import HTTPError, URLError
import unittest
from datetime import datetime
from unittest.mock import patch
from apx_monitor import get, failed_check, inspect, watchdog, JST, RAW, PAGES

CAL = dict(first_date='2026-01-01',last_date='2027-12-31',
           closed_dates=['2026-12-31','2027-01-01'])
def at(value):
    return datetime.fromisoformat(value).replace(tzinfo=JST)

class DailyMonitor(unittest.TestCase):
    def setUp(self):
        env = patch.dict(os.environ, {'APX_DEPLOY_CONCLUSION':''})
        env.start()
        self.addCleanup(env.stop)
        self.record = dict(sourceRunId='r', evaluationDate='2026-12-28')
        self.paths = {k:'formal/'+k+'.json' for k in ['latest','ranking','history','validation']}
        self.ops = dict(self.record, publicationMode='FORMAL', artifacts=self.paths,
            priceAsOf='2026-12-28',dataDates={'price':'2026-12-28'},
            formalEligibility={'allowed':True,'reasons':[]},formalState=self.record.copy(),
            disclosureCutoff='2026-12-28T23:59:59+09:00', forecastPrepared=True,
            coverage=dict(includedCount=1,highConfidenceCount=1,highConfidenceRatio=1,unresolvedConflicts=0))
        self.models = {name:dict(self.record,status='VERIFIED',count=1)
                       for name in ['Aggressive','LeadingCandidate']}
        self.files = {
            'operations/calendar.json':CAL,'operations/latest.json':self.ops,
            self.paths['latest']:dict(self.record,status='FORMAL'),
            self.paths['ranking']:dict(self.record,stocks=[{'confidence':1}]),
            self.paths['history']:dict(self.record,models=self.models),
            self.paths['validation']:dict(self.record,models={
                k:{'predictedAt':'2026-12-29T09:03:00+09:00'} for k in ['Core',*self.models]})}

    def fetch(self,url):
        return self.files[url.removeprefix(RAW+'main/').removeprefix(PAGES).split('?')[0]]

    def check(self,t='2026-12-29T09:37'):
        return inspect(now=at(t),commit='main',fetch=self.fetch)

    def guard(self,t,health=None):
        return watchdog(now=at(t),fetch=lambda url: CAL if 'calendar' in url else health)

    def test_verified(self):
        h=self.check()
        self.assertEqual(h['status'],'HEALTHY')
        self.assertEqual(h['publicationReceipt']['status'],'HTTPS_VERIFIED')
        self.assertEqual(self.guard('2026-12-29T10:17',h)['status'],'HEALTHY')

    def test_delayed_jobs(self):
        self.assertEqual(self.check('2026-12-30T00:57')['status'],'PENDING')
        self.assertEqual(self.guard('2026-12-30T02:21')['status'],'PENDING')
        self.assertEqual(self.check('2026-12-30T09:36')['status'],'PENDING')
        self.assertEqual(self.check('2026-12-30T09:37')['issues'],['DAILY_EVALUATION_STALE'])

    def test_history(self):
        del self.models['Aggressive']
        self.models['LeadingCandidate']['sourceRunId']='other'
        h=self.check('2026-12-30T10:00')
        self.assertIn('AGGRESSIVE_HISTORY_NOT_SAVED',h['issues'])
        self.assertIn('LEADINGCANDIDATE_HISTORY_RUN_MISMATCH',h['issues'])
        self.assertNotIn('publicationReceipt',h)

    def test_early_publish_and_late_heartbeat(self):
        h=self.check('2026-12-29T09:13')
        self.assertEqual(h['status'],'HEALTHY')
        self.assertIn('PRIMARY_MONITOR_BEFORE_DUE',self.guard('2026-12-29T10:17',h)['issues'])
        self.assertIn('PRIMARY_MONITOR_HEARTBEAT_EXPIRED',self.guard('2026-12-29T11:17',h)['issues'])

    def test_validation_and_inputs(self):
        self.files[self.paths['validation']]['sourceRunId']='other'
        self.ops['dataDates']['price']='2026-12-25'
        self.ops['disclosureCutoff']='wrong'
        self.assertEqual(self.check()['issues'],['DISCLOSURE_CUTOFF_MISMATCH','INPUT_DATE_MISMATCH','VALIDATION_RUN_MISMATCH'])

    def test_holiday_and_reopening(self):
        self.assertEqual(self.check('2027-01-01T12:00')['status'],'NON_TRADING_DAY')
        self.assertEqual(self.guard('2027-01-03T10:17')['status'],'NON_TRADING_DAY')
        self.assertEqual(self.check('2027-01-04T09:37')['expectedEvaluationDate'],'2026-12-30')
        self.assertEqual(self.check('2027-01-04T09:37')['status'],'FAILED')

    def test_block_conflicts(self):
        self.ops['coverage']['unresolvedConflicts']=20
        h=self.check()
        self.assertIn('UNRESOLVED_CONFLICTS',h['issues'])
        self.assertNotIn('publicationReceipt',h)

    def test_failed_deployment_not_suppressed(self):
        os.environ['APX_DEPLOY_CONCLUSION']='failure'
        self.assertIn('PAGES_DEPLOYMENT_FAILED',self.check('2026-12-30T00:57')['issues'])


    def test_history_before_deadline_and_count(self):
        self.ops['coverage']['masterCount']=2
        self.models['Aggressive']['status']='UNVERIFIED'
        self.models['Aggressive']['count']=2
        h=self.check('2027-01-04T09:36')
        self.assertEqual(h['status'],'FAILED')
        self.assertIn('LEADINGCANDIDATE_HISTORY_COUNT_MISMATCH',h['issues'])
        self.assertIn('AGGRESSIVE_HISTORY_UNVERIFIED',h['issues'])

    def test_year_turn_and_cutoff(self):
        from apx_monitor import expected
        self.assertEqual(expected(at('2027-01-04T09:36'),CAL),
                         ('2026-12-30','2027-01-03T23:59:59+09:00'))
        self.assertEqual(self.check('2027-01-04T09:36')['status'],'PENDING')
        self.assertEqual(self.check('2027-01-04T09:37')['issues'],['DAILY_EVALUATION_STALE'])
        for t in ['2026-01-01T09:37','2028-01-01T09:37']:
            with self.assertRaisesRegex(ValueError,'CALENDAR_OUT_OF_COVERAGE'):
                self.check(t)

    def test_provisional_does_not_prove_publication(self):
        self.ops.update(publicationMode='PROVISIONAL',forecastPrepared=False,
                        formalEligibility={'allowed':False,'reasons':['UNRESOLVED_CONFLICTS']})
        self.files[self.paths['latest']]['status']='PROVISIONAL'
        self.ops['coverage']['unresolvedConflicts']=20
        h=self.check()
        self.assertEqual(set(h['issues']),{'UNRESOLVED_CONFLICTS','FORMAL_WITHHELD_SEE_REASONS'})
        self.assertNotIn('publicationReceipt',h)

        delayed=self.check('2026-12-30T00:57')
        self.assertEqual(delayed['status'],'PENDING')
        self.assertIn('UNRESOLVED_CONFLICTS',delayed['previousIssues'])
        self.assertNotIn('publicationReceipt',delayed)
        self.assertEqual(self.check('2026-12-30T09:37')['status'],'FAILED')
        del self.models['Aggressive']
        self.assertIn('AGGRESSIVE_HISTORY_NOT_SAVED',self.check('2026-12-30T00:57')['issues'])

    def test_holiday_deployment_failure(self):
        os.environ['APX_DEPLOY_CONCLUSION']='failure'
        self.assertIn('PAGES_DEPLOYMENT_FAILED',self.check('2027-01-01T09:37')['issues'])

    def test_watchdog_clock(self):
        h=self.check()
        h['checkedAt']=at('2026-12-29T10:19').isoformat()
        self.assertIn('PRIMARY_MONITOR_CLOCK_INVALID',self.guard('2026-12-29T10:17',h)['issues'])
        self.assertEqual(self.guard('2026-12-30T10:16',h)['status'],'PENDING')
        self.assertIn('PRIMARY_MONITOR_DID_NOT_RUN',self.guard('2026-12-30T10:17',h)['issues'])

    def test_mixed_pages_before_due(self):
        def fetch(url):
            data=self.fetch(url)
            return dict(data,sourceRunId='another') if url.startswith(PAGES) and 'ranking' in url else data
        h=inspect(now=at('2026-12-30T00:57'),commit='main',fetch=fetch)
        self.assertIn('PAGES_COMMIT_MISMATCH_RANKING',h['issues'])

class FetchTests(unittest.TestCase):
    url=PAGES+'formal/ranking.json?test=private'
    def failure(self,code,headers=None):
        return HTTPError(self.url,code,'private',headers or {},None)

    def setUp(self):
        for name in ['urlopen','sleep']:
            m=patch('apx_monitor.'+name)
            setattr(self,name,m.start())
            self.addCleanup(m.stop)

    def test_temporary_failure_then_success(self):
        self.urlopen.side_effect=[self.failure(503),URLError(TimeoutError()),io.BytesIO(b'{"ok":true}')]
        self.assertEqual(get(self.url),{'ok':True})
        self.assertEqual(self.sleep.call_count,2)
        self.assertEqual(self.urlopen.call_count,3)

    def test_retry_after(self):
        self.urlopen.side_effect=[self.failure(429,{'Retry-After':'8'}),io.BytesIO(b'{}')]
        self.assertEqual(get(self.url),{})
        self.sleep.assert_called_once_with(8)

    def test_persistent_outage(self):
        self.urlopen.side_effect=[self.failure(502) for _ in range(3)]
        with self.assertRaises(HTTPError) as caught:get(self.url)
        result=failed_check(caught.exception)
        self.assertEqual(result['status'],'FAILED')
        self.assertEqual(result['fetchDetail'],dict(source='github-pages',resource='ranking.json',httpStatus=502,attempts=3))
        self.assertNotIn('private',json.dumps(result))
        self.assertEqual(self.urlopen.call_count,3)
        result['checkedAt']=at('2026-12-29T16:37').isoformat()
        w=watchdog(now=at('2026-12-29T17:24'),fetch=lambda u: CAL if 'calendar' in u else result)
        self.assertEqual(w['primaryFetchDetail'],result['fetchDetail'])
        self.assertEqual(w['issues'],['PRIMARY_MONITOR_UNHEALTHY'])
        self.assertEqual(w['primaryIssues'],['MONITOR_FETCH_OR_SCHEMA_FAILURE'])

    def test_no_blind_retry(self):
        for code in [401,403,404,429]:
            with self.subTest(code=code):
                self.urlopen.side_effect=self.failure(code,{'Retry-After':'120'})
                with self.assertRaises(HTTPError) as caught:get(self.url)
                self.assertEqual(failed_check(caught.exception)['fetchDetail']['attempts'],1)
        self.sleep.assert_not_called()

    def test_invalid_json_is_not_a_transient_http_error(self):
        self.urlopen.return_value=io.BytesIO(b'not a json file')
        with self.assertRaises(ValueError) as caught:get(self.url)
        self.assertEqual(failed_check(caught.exception)['fetchDetail']['resource'],'ranking.json')
        self.sleep.assert_not_called()

if __name__=='__main__':
    unittest.main()
